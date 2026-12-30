package ch.duartesantos.opengym;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

/** One logical SDK request in flight across Native receipts, JS and metadata.
 * SDK timeouts cannot cancel firmware I/O; tokens make late callbacks inert.
 * Payload durability/retry belongs to Inbox/Outbox/transfer owners, not this gate.
 */
final class WatchSendGate<Q, R> {
    interface Timer { Object after(long millis, Runnable action); void cancel(Object token); }
    interface Sender<Q, R> { void send(Q request, Consumer<R> completion); }
    private final Timer timer;
    private final Sender<Q, R> sender;
    private final List<Job> pending = new ArrayList<>();
    private final HashMap<String, Job> pendingSlots = new HashMap<>();
    private Job active;
    private long generation;
    private int highBurst, mediumBurst;
    private final class Job {
        final Q request; final int priority; final Consumer<R> completion; final long epoch; final String slotKey;
        final BooleanSupplier valid;
        Object timeout; boolean done;
        Job(Q request, int priority, Consumer<R> completion, BooleanSupplier valid, String slotKey) {
            this.request=request; this.priority=priority; this.completion=completion; this.valid=valid; this.epoch=generation; this.slotKey=slotKey;
        }
    }
    WatchSendGate(Timer timer, Sender<Q, R> sender) { this.timer=timer; this.sender=sender; }
    synchronized boolean offer(Q request, int priority, Consumer<R> completion) {
        return offer(request, priority, completion, () -> true);
    }
    synchronized boolean offer(Q request, int priority, Consumer<R> completion, BooleanSupplier valid) {
        return offerSlot(null, request, priority, completion, valid);
    }
    synchronized boolean offerSlot(String slotKey, Q request, int priority, Consumer<R> completion, BooleanSupplier valid) {
        if (priority < 0 || priority > 2) { completion.accept(null); return false; }
        if (slotKey != null && pendingSlots.containsKey(slotKey)) {
            Job previous = pendingSlots.remove(slotKey);
            pending.remove(previous);
            previous.done = true;
            timer.cancel(previous.timeout);
            previous.completion.accept(null);
        }
        if (slotKey == null && pending.size() >= 128) { completion.accept(null); return false; }
        Job job = new Job(request, priority, completion, valid, slotKey);
        pending.add(job);
        if (slotKey != null) pendingSlots.put(slotKey, job);
        pump(); return true;
    }
    private void pump() {
        if (active != null || pending.isEmpty()) return;
        int wanted = 0;
        if (highBurst >= 8 && pending.stream().anyMatch(j -> j.priority > 0)) wanted = 1;
        if (mediumBurst >= 16 && pending.stream().anyMatch(j -> j.priority == 2)) wanted = 2;
        Job chosen = null;
        for (Job job : pending) if (job.priority >= wanted && (chosen == null || job.priority < chosen.priority)) chosen = job;
        if (chosen == null) chosen = pending.get(0);
        pending.remove(chosen);
        if (chosen.slotKey != null && pendingSlots.get(chosen.slotKey) == chosen) pendingSlots.remove(chosen.slotKey);
        active=chosen;
        if (!chosen.valid.getAsBoolean()) { finish(chosen, null); return; }
        if (chosen.priority == 0) highBurst++; else highBurst=0;
        if (chosen.priority < 2) mediumBurst++; else mediumBurst=0;
        final Job job = chosen;
        job.timeout=timer.after(6500, () -> finish(job, null));
        try { sender.send(job.request, response -> finish(job, response)); }
        catch (Exception e) { finish(job, null); }
    }
    private synchronized void finish(Job job, R response) {
        if (job.done || active != job || job.epoch != generation) return;
        job.done=true; timer.cancel(job.timeout); active=null;
        try { job.completion.accept(response); } finally { pump(); }
    }
    synchronized void invalidate() {
        generation++;
        List<Job> abandoned = new ArrayList<>(pending); pending.clear(); pendingSlots.clear();
        if (active != null) { abandoned.add(active); active=null; }
        for (Job job : abandoned) { job.done=true; timer.cancel(job.timeout); job.completion.accept(null); }
    }
}
