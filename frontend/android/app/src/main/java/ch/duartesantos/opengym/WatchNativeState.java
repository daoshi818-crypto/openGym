package ch.duartesantos.opengym;

import org.json.JSONArray;
import org.json.JSONObject;
import org.mozilla.javascript.Context;
import org.mozilla.javascript.Function;
import org.mozilla.javascript.Scriptable;
import org.mozilla.javascript.ScriptableObject;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

/** Serializes route invalidation, WebView checkpoints and SDK business writes under one lock. */
final class WatchNativeState {
    interface Store { JSONObject read() throws Exception; void write(JSONObject state) throws Exception; }
    interface Reducer { JSONObject apply(JSONObject before, JSONObject event, long now, String owner, String id) throws Exception; }
    private static final Pattern ID = Pattern.compile("[a-zA-Z0-9:_-]{1,128}");
    private final Store store;
    private final Reducer reducer;
    private final LinkedHashSet<String> retired = new LinkedHashSet<>();
    private String epoch = "", peer = "", owner = "", selected = "";
    private boolean armed, proved;
    private String challenge = "";
    private String sessionId = "";
    WatchNativeState(Store store, Reducer reducer) { this.store = store; this.reducer = reducer; }

    synchronized void select(String id, String profile) {
        if (!selected.equals(id) || !owner.equals(profile)) invalidate();
        selected = id; owner = profile;
    }
    synchronized void setSession(String sid) { sessionId = sid; }
    synchronized void invalidate() {
        if (!epoch.isEmpty()) {
            retired.add(peer + "\n" + epoch);
            if (retired.size() > 64) retired.remove(retired.iterator().next());
        }
        epoch = ""; peer = ""; armed = false; proved = false; challenge = "";
    }
    synchronized boolean hello(String source, String next) {
        if (!ID.matcher(source).matches() || !ID.matcher(next).matches() || !source.equals(selected) ||
            retired.contains(source + "\n" + next)) return false;
        if (next.equals(epoch) && source.equals(peer)) return true;
        invalidate(); epoch = next; peer = source;
        return true;
    }
    synchronized boolean matches(String source, String candidate) {
        return !epoch.isEmpty() && epoch.equals(candidate) && peer.equals(source);
    }
    synchronized boolean beginProof(String source, String candidate, String requestId) {
        if (!matches(source, candidate) || !ID.matcher(requestId).matches()) return false;
        challenge = requestId;
        return true;
    }
    synchronized boolean receiveProof(String source, String candidate, String requestId) {
        if (!matches(source, candidate) || challenge.isEmpty() || !challenge.equals(requestId)) return false;
        challenge = "";
        proved = true;
        return true;
    }
    synchronized boolean arm(String source, String candidate) {
        if (!proved || !matches(source, candidate)) return false;
        armed = true;
        return true;
    }
    synchronized boolean accepts(String source, String candidate) { return armed && matches(source, candidate); }
    synchronized JSONObject checkpoint(JSONObject value, String profile, String cursor) throws Exception {
        JSONObject saved = store.read();
        JSONObject prior = saved == null ? null : saved.optJSONObject("_watchNative");
        if (prior != null && prior.optString("owner").equals(profile) && !prior.optString("id").equals(cursor)) return saved;
        value.remove("_watchNative");
        value.remove("_watchNativeBase");
        value.put("_nativeMirrorOwner", profile);
        store.write(value);
        return null;
    }
    synchronized JSONObject commit(JSONObject event, long now, BooleanSupplier routeAvailable) throws Exception {
        if (!accepts(event.optString("sourceInstallationId", event.optString("installationId")), event.optString("linkEpoch"))) return null;
        JSONObject before = store.read();
        if (before == null || !owner.equals(before.optString("_nativeMirrorOwner"))) return null;
        String sid = event.optString("sid");
        if (sid.isEmpty() || !sessionId.equals(sid)) {
            // A close receipt can be lost when the service stops. Reconfirm
            // the stored terminal decision without running a closed session.
            JSONObject closed = before.optJSONObject("watchClosed");
            JSONObject decision = closed == null ? null : closed.optJSONObject(sid);
            String id = event.optString("eventId");
            if ("session_close".equals(event.optString("t")) && decision != null && !id.isEmpty() && id.equals(decision.optString("eventId"))) {
                return new JSONObject().put("status", "committed");
            }
            return null;
        }
        JSONObject result = reducer.apply(before, event, now, owner, UUID.randomUUID().toString());
        if (!routeAvailable.getAsBoolean()) { invalidate(); return null; }
        JSONObject next = result == null ? null : result.optJSONObject("state");
        if (next != null) {
            JSONObject base = before.optJSONObject("_watchNativeBase");
            if (base == null) base = new JSONObject();
            LinkedHashSet<String> keys = new LinkedHashSet<>();
            before.keys().forEachRemaining(keys::add);
            next.keys().forEachRemaining(keys::add);
            for (String key : keys) {
                if (key.equals("_watchNative") || key.equals("_watchNativeBase") || key.equals("_ts") || base.has(key)) continue;
                if (before.has(key) != next.has(key) ||
                        !java.util.Objects.equals(String.valueOf(before.opt(key)), String.valueOf(next.opt(key)))) {
                    base.put(key, new JSONObject().put("present", before.has(key)).put("value", before.opt(key)));
                }
            }
            next.put("_watchNativeBase", base);
            store.write(next);
        }
        return result;
    }
    synchronized JSONObject read() throws Exception { return store.read(); }

    synchronized JSONArray syncFrames(String snapshot, long now) throws Exception {
        JSONObject state = store.read();
        if (sessionId.isEmpty() || state == null || !owner.equals(state.optString("_nativeMirrorOwner")) || !(reducer instanceof ScriptReducer)) return new JSONArray();
        JSONObject active = state.optJSONObject("active");
        if (active == null || !sessionId.equals(active.optString("watchSid", active.optString("start")))) return new JSONArray();
        return ((ScriptReducer) reducer).frames(state, snapshot, now);
    }

    /** Dedicated JS scope, initialized lazily, never given Java/Android APIs or dynamic code. */
    static final class ScriptReducer implements Reducer {
        interface Asset { InputStream open() throws IOException; }
        private final Asset asset;
        private Scriptable scope;
        private Function reduce;
        private Function syncFrames;
        ScriptReducer(Asset asset) { this.asset = asset; }
        private void initialize(Context cx) throws Exception {
            cx.setInterpretedMode(true);
            cx.setLanguageVersion(Context.VERSION_ECMASCRIPT);
            if (reduce != null) return;
            Scriptable next = cx.initSafeStandardObjects();
            try (InputStreamReader reader = new InputStreamReader(asset.open(), StandardCharsets.UTF_8)) {
                cx.evaluateReader(next, reader, "watch-native-reducer.js", 1, null);
            }
            Scriptable namespace = (Scriptable) ScriptableObject.getProperty(next, "OpenGymWatchReducer");
            syncFrames = (Function) ScriptableObject.getProperty(namespace, "syncFrames");
            reduce = (Function) ScriptableObject.getProperty(namespace, "reduce");
            scope = next;
        }
        public JSONObject apply(JSONObject before, JSONObject event, long now, String profile, String id) throws Exception {
            try (Context cx = Context.enter()) {
                initialize(cx);
                String result = Context.toString(reduce.call(cx, scope, scope, new Object[]{before.toString(), event.toString(), now, profile, id}));
                return "null".equals(result) ? null : new JSONObject(result);
            }
        }
        JSONArray frames(JSONObject before, String snapshot, long now) throws Exception {
            try (Context cx = Context.enter()) {
                initialize(cx);
                return new JSONArray(Context.toString(syncFrames.call(cx, scope, scope, new Object[]{before.toString(), snapshot, now})));
            }
        }
    }
}
