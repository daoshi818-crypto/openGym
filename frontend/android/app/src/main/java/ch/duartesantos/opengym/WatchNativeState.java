package ch.duartesantos.opengym;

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
    private boolean armed;
    WatchNativeState(Store store, Reducer reducer) { this.store = store; this.reducer = reducer; }

    synchronized void select(String id, String profile) {
        if (!selected.equals(id) || !owner.equals(profile)) invalidate();
        selected = id; owner = profile;
    }
    synchronized void invalidate() {
        if (!epoch.isEmpty()) {
            retired.add(peer + "\n" + epoch);
            if (retired.size() > 64) retired.remove(retired.iterator().next());
        }
        epoch = ""; peer = ""; armed = false;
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
    synchronized void arm(String source, String candidate) { if (matches(source, candidate)) armed = true; }
    synchronized boolean accepts(String source, String candidate) { return armed && matches(source, candidate); }
    synchronized JSONObject checkpoint(JSONObject value, String profile) throws Exception {
        JSONObject saved = store.read();
        JSONObject prior = saved == null ? null : saved.optJSONObject("_watchNative");
        JSONObject incoming = value.optJSONObject("_watchNative");
        if (prior != null && prior.optString("owner").equals(profile) &&
            (incoming == null || !prior.optString("id").equals(incoming.optString("id")))) return saved;
        if (incoming != null && !incoming.optString("owner").equals(profile)) value.remove("_watchNative");
        value.put("_nativeMirrorOwner", profile);
        store.write(value);
        return null;
    }
    synchronized JSONObject commit(JSONObject event, long now) throws Exception {
        if (!accepts(event.optString("sourceInstallationId", event.optString("installationId")), event.optString("linkEpoch"))) return null;
        JSONObject before = store.read();
        if (before == null || !owner.equals(before.optString("_nativeMirrorOwner"))) return null;
        JSONObject result = reducer.apply(before, event, now, owner, UUID.randomUUID().toString());
        if (result != null) store.write(result.getJSONObject("state"));
        return result;
    }
    synchronized JSONObject read() throws Exception { return store.read(); }

    /** Dedicated JS scope, initialized lazily, never given Java/Android APIs or dynamic code. */
    static final class ScriptReducer implements Reducer {
        interface Asset { InputStream open() throws IOException; }
        private final Asset asset;
        private Scriptable scope;
        private Function reduce;
        ScriptReducer(Asset asset) { this.asset = asset; }
        public JSONObject apply(JSONObject before, JSONObject event, long now, String profile, String id) throws Exception {
            try (Context cx = Context.enter()) {
                cx.setInterpretedMode(true);
                cx.setLanguageVersion(Context.VERSION_ES6);
                if (reduce == null) {
                    Scriptable next = cx.initSafeStandardObjects();
                    try (InputStreamReader reader = new InputStreamReader(asset.open(), StandardCharsets.UTF_8)) {
                        cx.evaluateReader(next, reader, "watch-native-reducer.js", 1, null);
                    }
                    Scriptable namespace = (Scriptable) ScriptableObject.getProperty(next, "OpenGymWatchReducer");
                    reduce = (Function) ScriptableObject.getProperty(namespace, "reduce");
                    scope = next;
                }
                String result = Context.toString(reduce.call(cx, scope, scope, new Object[]{before.toString(), event.toString(), now, profile, id}));
                return "null".equals(result) ? null : new JSONObject(result);
            }
        }
    }
}
