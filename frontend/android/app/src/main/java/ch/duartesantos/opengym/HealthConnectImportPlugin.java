package ch.duartesantos.opengym;

import android.os.Build;
import androidx.activity.result.ActivityResult;
import androidx.health.connect.client.HealthConnectClient;
import androidx.health.connect.client.HealthConnectFeatures;
import androidx.health.connect.client.PermissionController;
import androidx.health.connect.client.permission.HealthPermission;
import androidx.health.connect.client.records.ExerciseSessionRecord;
import androidx.health.connect.client.records.metadata.Metadata;
import androidx.health.connect.client.request.ReadRecordsRequest;
import androidx.health.connect.client.response.ReadRecordsResponse;
import androidx.health.connect.client.time.TimeRangeFilter;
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
import java.time.temporal.ChronoUnit;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import kotlin.coroutines.EmptyCoroutineContext;
import kotlin.jvm.JvmClassMappingKt;
import kotlinx.coroutines.BuildersKt;

@CapacitorPlugin(name = "HealthConnectImport")
public class HealthConnectImportPlugin extends Plugin {
    private static final String PROVIDER = "com.google.android.apps.healthdata";
    private static final String READ = "android.permission.health.READ_EXERCISE";
    private static final String HISTORY = HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private boolean available() {
        return Build.VERSION.SDK_INT >= 28 &&
                HealthConnectClient.getSdkStatus(getContext(), PROVIDER) == HealthConnectClient.SDK_AVAILABLE;
    }

    private HealthConnectClient client() {
        return HealthConnectClient.getOrCreate(getContext(), PROVIDER);
    }

    private Set<String> granted() throws InterruptedException {
        return BuildersKt.runBlocking(EmptyCoroutineContext.INSTANCE,
                (scope, cont) -> client().getPermissionController().getGrantedPermissions(cont));
    }

    private boolean supportsHistory() {
        return client().getFeatures().getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY)
                == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE;
    }

    @PluginMethod
    public void status(PluginCall call) {
        worker.execute(() -> resolveStatus(call));
    }

    private void resolveStatus(PluginCall call) {
        try {
            JSObject result = new JSObject();
            boolean available = available();
            result.put("available", available);
            if (available) {
                Set<String> permissions = granted();
                result.put("granted", permissions.contains(READ));
                result.put("historySupported", supportsHistory());
                result.put("historyGranted", permissions.contains(HISTORY));
            }
            call.resolve(result);
        } catch (Exception e) {
            call.reject(e.getMessage(), "failed");
        }
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (!available()) {
            call.reject("Health Connect is unavailable", "unavailable");
            return;
        }
        try {
            Set<String> permissions = new HashSet<>();
            permissions.add(READ);
            if (supportsHistory()) permissions.add(HISTORY);
            var contract = PermissionController.createRequestPermissionResultContract(PROVIDER);
            startActivityForResult(call, contract.createIntent(getContext(), permissions), "permissionResult");
        } catch (Exception e) {
            call.reject(e.getMessage(), "failed");
        }
    }

    @ActivityCallback
    private void permissionResult(PluginCall call, ActivityResult result) {
        if (call != null) worker.execute(() -> resolveStatus(call));
    }

    @PluginMethod
    public void readSessions(PluginCall call) {
        worker.execute(() -> {
            try {
                if (!available()) {
                    call.reject("Health Connect is unavailable", "unavailable");
                    return;
                }
                Set<String> permissions = granted();
                if (!permissions.contains(READ)) throw new SecurityException("Exercise permission is required");
                boolean history = supportsHistory() && permissions.contains(HISTORY);
                String token = call.getString("pageToken");
                Long endMs = call.getLong("end");
                if (endMs == null || endMs <= 0) {
                    call.reject("A read end time is required", "failed");
                    return;
                }
                if (token != null && !Boolean.valueOf(history).equals(call.getBoolean("fullHistory"))) {
                    call.reject("Health Connect permissions changed during import", "permission");
                    return;
                }
                Instant end = Instant.ofEpochMilli(endMs);
                TimeRangeFilter range = history ? TimeRangeFilter.before(end)
                        : TimeRangeFilter.between(end.minus(30, ChronoUnit.DAYS), end);
                HealthConnectClient client = client();
                JSArray sessions = new JSArray();
                ReadRecordsRequest<ExerciseSessionRecord> request = new ReadRecordsRequest<>(
                        JvmClassMappingKt.getKotlinClass(ExerciseSessionRecord.class), range,
                        Collections.emptySet(), true, 100, token);
                ReadRecordsResponse<ExerciseSessionRecord> page = BuildersKt.runBlocking(
                        EmptyCoroutineContext.INSTANCE, (scope, cont) -> client.readRecords(request, cont));
                for (ExerciseSessionRecord record : page.getRecords()) {
                    JSObject session = toSession(record);
                    if (session != null) sessions.put(session);
                }
                JSObject result = new JSObject();
                result.put("sessions", sessions);
                result.put("pageToken", page.getPageToken());
                result.put("historyLimited", !history);
                call.resolve(result);
            } catch (SecurityException e) {
                call.reject(e.getMessage(), "permission");
            } catch (Exception e) {
                call.reject(e.getMessage(), "failed");
            }
        });
    }

    private JSObject toSession(ExerciseSessionRecord record) {
        Metadata metadata = record.getMetadata();
        String source = metadata.getDataOrigin().getPackageName();
        String clientId = metadata.getClientRecordId();
        if (source.equals(getContext().getPackageName()) || source.equals("ch.duartesantos.opengym")
                || source.startsWith("ch.duartesantos.opengym.")
                || (clientId != null && clientId.startsWith("opengym-w-"))) return null;
        Instant start = record.getStartTime();
        ZoneOffset offset = record.getStartZoneOffset();
        String day = (offset != null ? start.atOffset(offset).toLocalDate()
                : start.atZone(ZoneId.systemDefault()).toLocalDate()).toString();
        JSObject row = new JSObject();
        row.put("source", source);
        row.put("nativeId", metadata.getId());
        row.put("clientId", clientId);
        row.put("clientVersion", Long.toString(metadata.getClientRecordVersion()));
        row.put("modified", metadata.getLastModifiedTime().toEpochMilli());
        row.put("day", day);
        row.put("start", start.toEpochMilli());
        row.put("end", record.getEndTime().toEpochMilli());
        row.put("type", record.getExerciseType());
        row.put("title", record.getTitle());
        row.put("notes", record.getNotes());
        return row;
    }

    @Override
    protected void handleOnDestroy() {
        worker.shutdown();
    }
}
