package ch.duartesantos.opengym;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.contract.ActivityResultContract;
import androidx.health.connect.client.HealthConnectClient;
import androidx.health.connect.client.PermissionController;
import androidx.health.connect.client.records.ExerciseSessionRecord;
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord;
import androidx.health.connect.client.records.HeartRateRecord;
import androidx.health.connect.client.units.Energy;
import androidx.health.connect.client.records.Record;
import androidx.health.connect.client.records.WeightRecord;
import androidx.health.connect.client.records.metadata.Metadata;
import androidx.health.connect.client.units.Mass;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.jvm.JvmClassMappingKt;
import kotlinx.coroutines.BuildersKt;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Writes finished workouts and weigh-ins to Health Connect (#200), the phone's own store for
 * health data, so other apps can read them. Write-only and off until the user turns it on in
 * Settings: no permission is asked for before that. What to write is worked out in JS
 * (lib/health-connect.js); this side only turns those plain objects into records.
 *
 * Every record carries openGym's own id as its clientRecordId, so writing it again replaces it,
 * and "remove" finds exactly the records openGym wrote. The version is the time of the write:
 * Health Connect keeps a rewritten record only when its version is higher than the stored one.
 *
 * The client's API is Kotlin suspend functions. They are called from a worker thread through
 * runBlocking, which keeps the Android project Java-only.
 *
 * The client library needs Android 8 (API 26) and Health Connect itself Android 9 (API 28); the
 * app supports Android 6, so every entry point checks the version before a Health Connect class
 * is touched, and answers "unsupported" below 9.
 *
 * Usage from JS (lib/health-sync.js):
 *   const HC = registerPlugin('HealthConnect');
 *   await HC.status();              // { status: 'available' | 'update' | 'missing' | 'unsupported', granted }
 *   await HC.requestPermissions();  // { granted }
 *   await HC.write({ sessions: [...], weights: [...] });
 *   await HC.remove({ sessions: [ids], weights: [ids] });
 *   await HC.openSettings();        // Health Connect's data screen, or its store page
 */
@CapacitorPlugin(name = "HealthConnect")
public class HealthConnectPlugin extends Plugin {

    private static final String PROVIDER = "com.google.android.apps.healthdata";
    // The literal permission names, as declared in AndroidManifest.xml.
    private static final String WRITE_EXERCISE = "android.permission.health.WRITE_EXERCISE";
    private static final String WRITE_WEIGHT = "android.permission.health.WRITE_WEIGHT";
    private static final String WRITE_CALORIES = "android.permission.health.WRITE_ACTIVE_CALORIES_BURNED";
    private static final String WRITE_HEART_RATE = "android.permission.health.WRITE_HEART_RATE";
    // Health Connect takes at most this many records in one insert.
    private static final int CHUNK = 500;

    // One at a time, in order: a remove queued behind a write must not overtake it.
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private static boolean supported() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P;
    }

    private static Set<String> permissions() {
        Set<String> p = new HashSet<>();
        p.add(WRITE_EXERCISE);
        p.add(WRITE_WEIGHT);
        return p;
    }

    private String sdkStatus() {
        if (!supported()) return "unsupported";
        int s = HealthConnectClient.Companion.getSdkStatus(getContext(), PROVIDER);
        if (s == HealthConnectClient.SDK_AVAILABLE) return "available";
        if (s == HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED) return "update";
        // Android 13 and lower need the Health Connect app; 14 and up have it built in, so
        // "missing" there means the phone has no Health Connect at all (some Android Go builds).
        return Build.VERSION.SDK_INT >= 34 ? "unsupported" : "missing";
    }

    private HealthConnectClient client() {
        return HealthConnectClient.Companion.getOrCreate(getContext(), PROVIDER);
    }

    @SuppressWarnings("unchecked")
    private Set<String> granted() throws InterruptedException {
        PermissionController pc = client().getPermissionController();
        return (Set<String>) BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE, (scope, cont) -> pc.getGrantedPermissions(cont));
    }

    @PluginMethod
    public void status(PluginCall call) {
        String status = sdkStatus();
        if (!"available".equals(status)) {
            JSObject r = new JSObject();
            r.put("status", status);
            r.put("granted", false);
            call.resolve(r);
            return;
        }
        worker.execute(() -> {
            try {
                JSObject r = new JSObject();
                r.put("status", status);
                Set<String> got = granted();
                r.put("granted", got.containsAll(permissions()));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage(), "failed");
            }
        });
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (!"available".equals(sdkStatus())) {
            call.reject("Health Connect is not available", "unavailable");
            return;
        }
        ActivityResultContract<Set<String>, Set<String>> contract = PermissionController.createRequestPermissionResultContract(PROVIDER);
        // Optional grants must never gate ordinary exercise and weight sync.
        Set<String> requested = permissions();
        requested.add(WRITE_CALORIES);
        requested.add(WRITE_HEART_RATE);
        Intent intent = contract.createIntent(getContext(), requested);
        startActivityForResult(call, intent, "permissionsResult");
    }

    @ActivityCallback
    private void permissionsResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        ActivityResultContract<Set<String>, Set<String>> contract = PermissionController.createRequestPermissionResultContract(PROVIDER);
        Set<String> got = contract.parseResult(result.getResultCode(), result.getData());
        // The dialog answers only for this time; ask Health Connect what stands now, since the
        // user may also have granted one of the two and not the other.
        worker.execute(() -> {
            try {
                JSObject r = new JSObject();
                r.put("granted", (got != null && got.containsAll(permissions())) || granted().containsAll(permissions()));
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage(), "failed");
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        if (!"available".equals(sdkStatus())) {
            call.reject("Health Connect is not available", "unavailable");
            return;
        }
        JSArray sessions = call.getArray("sessions", new JSArray());
        JSArray weights = call.getArray("weights", new JSArray());
        worker.execute(() -> {
            try {
                long version = System.currentTimeMillis();
                JSArray skipped = new JSArray();
                JSArray failed = new JSArray();
                for (int i = 0; i < sessions.length(); i++) {
                    org.json.JSONObject value;
                    String id = "";
                    try {
                        value = sessions.getJSONObject(i);
                        id = value.optString("id", "");
                        long start = value.optLong("start", 0), end = value.optLong("end", 0);
                        long now = System.currentTimeMillis();
                        if (id.isEmpty() || start < 978307200000L || end <= start || end - start > 604800000L
                                || end > now + 86400000L) {
                            skipped.put(id);
                            continue;
                        }
                        Record record = session(value, version);
                        BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE,
                                (scope, cont) -> client().insertRecords(Collections.singletonList(record), cont));
                        writeWatchRecords(value, id, start, end, version);
                    } catch (SecurityException e) {
                        throw e;
                    } catch (Exception e) {
                        (id.isEmpty() ? skipped : failed).put(id);
                    } catch (LinkageError e) {
                        (id.isEmpty() ? skipped : failed).put(id);
                    }
                }
                for (int i = 0; i < weights.length(); i++) {
                    String id = "";
                    try {
                        org.json.JSONObject value = weights.getJSONObject(i);
                        id = value.optString("id", "");
                        long time = value.optLong("time", 0);
                        double kg = value.optDouble("kg", Double.NaN);
                        if (id.isEmpty() || time < 978307200000L || time > System.currentTimeMillis() + 86400000L
                                || !(kg > 0 && kg < 1000) || Double.isInfinite(kg)) {
                            skipped.put(id);
                            continue;
                        }
                        Record record = weight(value, version);
                        BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE,
                                (scope, cont) -> client().insertRecords(Collections.singletonList(record), cont));
                    } catch (SecurityException e) {
                        throw e;
                    } catch (Exception e) {
                        (id.isEmpty() ? skipped : failed).put(id);
                    } catch (LinkageError e) {
                        (id.isEmpty() ? skipped : failed).put(id);
                    }
                }
                JSObject result = new JSObject();
                result.put("skipped", skipped);
                result.put("failed", failed);
                call.resolve(result);
            } catch (SecurityException e) {
                call.reject(e.getMessage(), "permission");
            } catch (Exception e) {
                call.reject(e.getMessage(), "failed");
            }
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        if (!"available".equals(sdkStatus())) {
            call.reject("Health Connect is not available", "unavailable");
            return;
        }
        JSArray sessions = call.getArray("sessions", new JSArray());
        JSArray weights = call.getArray("weights", new JSArray());
        worker.execute(() -> {
            try {
                List<String> sessionIds = ids(sessions);
                delete(ExerciseSessionRecord.class, sessionIds);
                deleteOptional(ActiveCaloriesBurnedRecord.class, "opengym:cal:", sessionIds);
                deleteOptional(HeartRateRecord.class, "opengym:hr:", sessionIds);
                delete(WeightRecord.class, ids(weights));
                call.resolve();
            } catch (SecurityException e) {
                call.reject(e.getMessage(), "permission");
            } catch (Exception e) {
                call.reject(e.getMessage(), "failed");
            }
        });
    }

    // Health Connect's own screen for the data apps wrote, where the user can look at and delete
    // what openGym wrote. Without Health Connect (Android 13 and lower), its store page instead.
    @PluginMethod
    public void openSettings(PluginCall call) {
        String status = sdkStatus();
        if ("unsupported".equals(status)) {
            call.reject("Health Connect is not available", "unavailable");
            return;
        }
        try {
            Intent intent = "available".equals(status)
                    ? HealthConnectClient.Companion.getHealthConnectManageDataIntent(getContext(), PROVIDER)
                    : new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + PROVIDER + "&url=healthconnect%3A%2F%2Fonboarding"));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage(), "failed");
        }
    }

    private void writeWatchRecords(JSONObject value, String id, long from, long to, long version) {
        if (!value.has("activeCaloriesKcal") && !value.has("heartRateSamples")) return;
        Instant start = Instant.ofEpochMilli(from), end = Instant.ofEpochMilli(to);
        try {
            double kcal = value.optDouble("activeCaloriesKcal", Double.NaN);
            if (kcal >= 0 && kcal <= 100000) {
                Record calories = new ActiveCaloriesBurnedRecord(start, offsetAt(start), end, offsetAt(end),
                        Energy.kilocalories(kcal), Metadata.manualEntry("opengym:cal:" + id, version));
                BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE,
                        (scope, cont) -> client().insertRecords(Collections.singletonList(calories), cont));
            }
        } catch (Exception | LinkageError ignored) { /* Optional grant or unsupported SDK. */ }
        try {
            org.json.JSONArray curve = value.optJSONArray("heartRateSamples");
            if (curve == null) return;
            List<HeartRateRecord.Sample> samples = new ArrayList<>();
            long last = from - 1;
            for (int i = 0; i < Math.min(120, curve.length()); i++) {
                JSONObject point = curve.optJSONObject(i);
                if (point == null) continue;
                long time = point.optLong("time"), bpm = point.optLong("bpm");
                if (time <= last || time > to || bpm < 1 || bpm > 300) continue;
                samples.add(new HeartRateRecord.Sample(Instant.ofEpochMilli(time), bpm));
                last = time;
            }
            if (samples.isEmpty()) return;
            Record heart = new HeartRateRecord(start, offsetAt(start), end, offsetAt(end),
                    samples, Metadata.manualEntry("opengym:hr:" + id, version));
            BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE,
                    (scope, cont) -> client().insertRecords(Collections.singletonList(heart), cont));
        } catch (Exception | LinkageError ignored) { /* Independent of calories and exercise. */ }
    }

    private void deleteOptional(Class<? extends Record> type, String prefix, List<String> ids) {
        try {
            List<String> keys = new ArrayList<>();
            for (String id : ids) keys.add(prefix + id);
            delete(type, keys);
        } catch (Exception | LinkageError ignored) { /* Optional permission may be revoked. */ }
    }

    private void delete(Class<? extends Record> type, List<String> clientIds) throws InterruptedException {
        for (int from = 0; from < clientIds.size(); from += CHUNK) {
            List<String> part = clientIds.subList(from, Math.min(clientIds.size(), from + CHUNK));
            BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE, (scope, cont) ->
                    client().deleteRecords(JvmClassMappingKt.getKotlinClass(type), Collections.emptyList(), part, cont));
        }
    }

    private static List<String> ids(JSArray array) throws JSONException {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < array.length(); i++) out.add(array.getString(i));
        return out;
    }

    // The offset in force at that moment where the phone is now: what Health Connect shows the
    // session's local time with.
    private static ZoneOffset offsetAt(Instant at) {
        return ZoneId.systemDefault().getRules().getOffset(at);
    }

    private static ExerciseSessionRecord session(JSONObject s, long version) throws JSONException {
        Instant start = Instant.ofEpochMilli(s.getLong("start"));
        Instant end = Instant.ofEpochMilli(s.getLong("end"));
        String title = s.optString("title", "");
        String notes = s.optString("notes", "");
        return new ExerciseSessionRecord(
                start, offsetAt(start), end, offsetAt(end),
                Metadata.manualEntry(s.getString("id"), version),
                exerciseType(s.optString("type")),
                title.isEmpty() ? null : title,
                notes.isEmpty() ? null : notes);
    }

    private static WeightRecord weight(JSONObject w, long version) throws JSONException {
        Instant time = Instant.ofEpochMilli(w.getLong("time"));
        return new WeightRecord(time, offsetAt(time), Mass.kilograms(w.getDouble("kg")),
                Metadata.manualEntry(w.getString("id"), version));
    }

    // The names lib/health-connect.js uses (SESSION_TYPES); anything else is "other".
    private static int exerciseType(String name) {
        switch (name) {
            case "strength_training": return ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING;
            case "walking": return ExerciseSessionRecord.EXERCISE_TYPE_WALKING;
            case "running": return ExerciseSessionRecord.EXERCISE_TYPE_RUNNING;
            case "biking_stationary": return ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY;
            case "elliptical": return ExerciseSessionRecord.EXERCISE_TYPE_ELLIPTICAL;
            case "stair_climbing_machine": return ExerciseSessionRecord.EXERCISE_TYPE_STAIR_CLIMBING_MACHINE;
            default: return ExerciseSessionRecord.EXERCISE_TYPE_OTHER_WORKOUT;
        }
    }
}
