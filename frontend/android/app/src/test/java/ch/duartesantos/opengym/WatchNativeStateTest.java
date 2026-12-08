package ch.duartesantos.opengym;

import org.json.JSONObject;
import org.junit.Test;
import java.nio.file.Files;
import java.nio.file.Paths;

import static org.junit.Assert.*;

public class WatchNativeStateTest {
    private static final String PEER = "watch1";
    private static final String OWNER = "profile1";
    private static final String FIRST = "link1";
    private static final String SECOND = "link2";

    private static final class Disk implements WatchNativeState.Store {
        String saved;
        int writes;
        boolean fail;
        public JSONObject read() throws Exception { return saved == null ? null : new JSONObject(saved); }
        public void write(JSONObject state) throws Exception {
            if (fail) throw new java.io.IOException("storage unavailable");
            saved = state.toString(); writes++;
        }
    }

    private WatchNativeState route(Disk disk) {
        WatchNativeState nativeState = new WatchNativeState(disk, new WatchNativeState.ScriptReducer(
                () -> Files.newInputStream(Paths.get("src/main/assets/public/watch-native-reducer.js"))));
        nativeState.select(PEER, OWNER);
        nativeState.setSession("s1");
        return nativeState;
    }

    private JSONObject workout() throws Exception {
        return new JSONObject("{\"unit\":\"kg\",\"workouts\":[],\"active\":{\"id\":\"w1\",\"name\":\"Push\",\"d\":\"2026-12-01\",\"start\":1000,\"watchSid\":\"s1\",\"watchSessionGeneration\":1,\"entries\":[{\"id\":\"bench\",\"entryInstanceId\":\"entry1\",\"sets\":[{\"setId\":\"r1\",\"w\":40,\"r\":\"8\",\"done\":false}]}]}}");
    }

    private JSONObject event(String type, String id, int rev, String epoch) throws Exception {
        return new JSONObject().put("t", type).put("eventId", id).put("sid", "s1")
                .put("sourceInstallationId", PEER).put("linkEpoch", epoch)
                .put("protocolVersion", 4).put("phoneLed", true).put("phoneSessionGeneration", 1)
                .put("entryInstanceId", "entry1").put("setId", "r1").put("rev", rev).put("at", 1500);
    }

    @Test public void makesBusinessReceiptsDurableAndRejectsRetiredRoute() throws Exception {
        Disk disk = new Disk();
        WatchNativeState nativeState = route(disk);
        assertNull(nativeState.checkpoint(workout(), OWNER, ""));
        assertTrue(nativeState.hello(PEER, FIRST));
        JSONObject set = event("set", "set1", 1, FIRST).put("weight", 42).put("reps", "9");
        assertNull(nativeState.commit(set, 1600, () -> true));
        assertFalse(nativeState.arm(PEER, FIRST));
        assertTrue(nativeState.beginProof(PEER, FIRST, "query-fresh"));
        assertFalse(nativeState.receiveProof(PEER, FIRST, "query-stale"));
        assertTrue(nativeState.receiveProof(PEER, FIRST, "query-fresh"));
        assertTrue(nativeState.arm(PEER, FIRST));
        disk.fail = true;
        assertThrows(java.io.IOException.class, () -> nativeState.commit(set, 1600, () -> true));
        assertEquals(1, disk.writes);
        disk.fail = false;
        JSONObject applied = nativeState.commit(set, 1600, () -> true);
        assertEquals("committed", applied.getString("status"));
        assertTrue(applied.has("state"));
        JSONObject pending = nativeState.checkpoint(workout(), OWNER, "");
        assertTrue(pending.getJSONObject("active").getJSONArray("entries").getJSONObject(0)
                .getJSONArray("sets").getJSONObject(0).getBoolean("done"));
        JSONObject duplicate = nativeState.commit(set, 1700, () -> true);
        assertEquals("committed", duplicate.getString("status"));
        assertFalse(duplicate.has("state"));
        assertEquals(2, disk.writes);
        assertNull(nativeState.commit(event("rest", "lost-during-reduce", 2, FIRST).put("leftSec", 90),
                1750, () -> false));
        assertEquals(2, disk.writes);
        assertFalse(nativeState.hello(PEER, FIRST));
        assertTrue(nativeState.hello(PEER, SECOND));
        assertTrue(nativeState.beginProof(PEER, SECOND, "query-second"));
        assertTrue(nativeState.receiveProof(PEER, SECOND, "query-second"));
        assertTrue(nativeState.arm(PEER, SECOND));
        nativeState.setSession("");
        assertNull(nativeState.commit(event("rest", "disabled-rest", 2, SECOND).put("leftSec", 90), 1750, () -> true));
        nativeState.setSession("different-session");
        assertNull(nativeState.commit(event("rest", "old-session-rest", 2, SECOND).put("leftSec", 90), 1750, () -> true));
        assertNull(nativeState.commit(event("rest", "old-rest", 2, FIRST).put("leftSec", 90), 2000, () -> true));
        nativeState.select("other-watch", OWNER);
        assertNull(nativeState.commit(set.put("linkEpoch", SECOND), 2000, () -> true));

        WatchNativeState reboot = route(disk);
        assertTrue(reboot.hello(PEER, FIRST));
        assertTrue(reboot.beginProof(PEER, FIRST, "query-after-reboot"));
        assertFalse(reboot.receiveProof(PEER, FIRST, "query-fresh"));
        assertFalse(reboot.arm(PEER, FIRST));
        assertNull(reboot.commit(event("rest", "uncommitted-before-reboot", 9, FIRST).put("leftSec", 90), 2000, () -> true));
        assertEquals("set1", reboot.read().getJSONObject("active").getJSONArray("watchEvents").getString(0));
        assertTrue(reboot.hello(PEER, "link3"));
        assertTrue(reboot.beginProof(PEER, "link3", "query-third"));
        assertTrue(reboot.receiveProof(PEER, "link3", "query-third"));
        assertTrue(reboot.arm(PEER, "link3"));
        JSONObject close = event("session_close", "close1", 2, "link3")
                .put("disposition", "saved").put("closedAt", 3000).put("calories", 83);
        assertNull(reboot.commit(event("session_close", "retired-close", 2, FIRST)
                .put("disposition", "saved").put("closedAt", 2900).put("calories", 999), 2900, () -> true));
        assertEquals("committed", reboot.commit(close, 3000, () -> true).getString("status"));
        assertTrue(reboot.read().isNull("active"));
        assertEquals(1, reboot.read().getJSONArray("workouts").length());
        JSONObject record = reboot.read().getJSONArray("workouts").getJSONObject(0);
        assertEquals(83, record.getInt("calories"));
        assertEquals("watch_estimate", record.getString("calorieSource"));
        assertEquals(83, record.getJSONObject("watchSegments").getJSONObject("s1").getInt("calories"));
        reboot.setSession("");
        assertEquals("committed", reboot.commit(close, 3100, () -> true).getString("status"));
        assertEquals(3, disk.writes);
        reboot.select(PEER, "profile2");
        assertNull(reboot.commit(close, 3200, () -> true));
        assertNull(reboot.checkpoint(workout(), "profile2", ""));
        assertEquals("profile2", reboot.read().getString("_nativeMirrorOwner"));
        assertFalse(reboot.read().has("_watchNative"));
    }

    @Test public void projectsPhoneStateForBackgroundStartAndOfflineCloseRecovery() throws Exception {
        WatchNativeState nativeState = route(new Disk());
        nativeState.checkpoint(workout(), OWNER, "");
        String idle = "{\"t\":\"STATE_SNAPSHOT\",\"protocolVersion\":4,\"linkEpoch\":\"link1\",\"requestId\":\"q1\",\"sid\":\"\",\"active\":false,\"terminal\":null}";
        JSONObject start = nativeState.syncFrames(routedSnapshot(idle), 3000).getJSONObject(0);
        assertEquals("START_SESSION", start.getString("t"));
        assertEquals("s1", start.getString("sid"));
        String closed = "{\"t\":\"STATE_SNAPSHOT\",\"protocolVersion\":4,\"linkEpoch\":\"link1\",\"requestId\":\"q2\",\"sid\":\"s1\",\"active\":false,\"terminal\":{\"sid\":\"s1\",\"disposition\":\"discarded\"}}";
        JSONObject restore = nativeState.syncFrames(routedSnapshot(closed), 3000).getJSONObject(0);
        assertEquals("SYNC_STATE", restore.getString("t"));
        assertEquals(40, restore.getJSONArray("exercises").getJSONObject(0).getJSONArray("sets").getJSONObject(0).getInt("weight"));
        nativeState.setSession("");
        assertEquals(0, nativeState.syncFrames(routedSnapshot(idle), 3000).length());
    }

    private String routedSnapshot(String message) {
        int hash = 0x811c9dc5;
        for (int i = 0; i < message.length(); i++) hash = (hash ^ message.charAt(i)) * 0x01000193;
        return message.substring(0, message.length() - 1) + ",\"wireHash\":\"" + Integer.toUnsignedString(hash, 16)
                + "\",\"sourceInstallationId\":\"" + PEER + "\"}";
    }
}
