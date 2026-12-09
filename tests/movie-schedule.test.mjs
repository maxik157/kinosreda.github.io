import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBacklogStore, planVersion, project } from '../movie-hub/model.mjs';

const profile = { id: 'member', name: 'Зритель' };
const firstDay = '2026-12-09';
const secondDay = '2026-12-16';

function fixture() {
    let value = {
        cards: [
            { id: 'a', title: 'Первый', timestamp: 40 },
            { id: 'b', title: 'Второй', timestamp: 30 },
            { id: 'c', title: 'Третий', timestamp: 20 },
            { id: 'd', title: 'Четвёртый', timestamp: 10, watchHistory: [1_755_000_000_000] }
        ],
        hub: { scheduleInitialized: true, next: { movieId: 'a', date: firstDay, updatedAt: 10, updatedBy: 'original' } }
    };
    let time = 100;
    let key = 0;
    const store = createBacklogStore({
        async transaction(update) {
            const next = update(structuredClone(value));
            if (next === undefined) return { committed: false };
            value = next;
            return { committed: true };
        }
    }, { now: () => ++time, pushKey: () => 'new-' + ++key });
    return { state: () => project(value), store };
}

test('the existing scheduled film counts toward the limit and rescheduling is atomic', async () => {
    const { state, store } = fixture();
    assert.equal(state().next.movieId, 'a');
    const previous = planVersion(state().next);
    const results = await Promise.all(['b', 'c', 'd'].map(id => store.schedule(id, firstDay, profile, { expected: '' })));
    assert.equal(results.filter(result => result.saved).length, 2);
    assert.equal(results.filter(result => result.full).length, 1);
    assert.deepEqual(state().plans.map(plan => plan.movieId), ['a', 'b', 'c']);

    assert.equal((await store.schedule('a', secondDay, profile, { expected: previous })).saved, true);
    assert.equal((await store.unschedule('a', previous)).conflict, true);
    assert.equal((await store.schedule('d', firstDay, profile, { expected: '' })).saved, true);
    assert.deepEqual(state().plans.map(plan => plan.movieId), ['b', 'c', 'd', 'a']);
    assert.equal((await store.watch('a', secondDay, { member: profile.name }, profile)).saved, true);
    assert.equal(state().next.movieId, 'b');
    assert.equal(state().history.find(session => session.movieId === 'a').plannedDate, secondDay);
});

test('priority survives schedule and removal preserves previous screenings', async () => {
    const { state, store } = fixture();
    assert.equal((await store.reorder('d', 'b', false)).saved, true);
    assert.deepEqual(state().backlog.map(movie => movie.id), ['d', 'b', 'c']);
    await store.schedule('d', secondDay, profile);
    const plan = state().plans.find(item => item.movieId === 'd');
    await store.unschedule('d', planVersion(plan));
    assert.deepEqual(state().backlog.map(movie => movie.id), ['d', 'b', 'c']);

    const previousHistory = state().history.map(session => [session.movieId, session.date]);
    assert.equal((await store.remove('d', profile)).saved, true);
    assert.deepEqual(state().backlog.map(movie => movie.id), ['b', 'c']);
    assert.deepEqual(state().history.map(session => [session.movieId, session.date]), previousHistory);
    const restored = await store.add({ title: 'Четвёртый' }, profile);
    assert.equal(restored.id, 'd');
    assert.deepEqual(state().backlog.map(movie => movie.id), ['b', 'c', 'd']);
});

test('replacement targets the selected film within a screening', async () => {
    const { state, store } = fixture();
    await store.schedule('b', firstDay, profile);
    await store.schedule('c', firstDay, profile);
    const b = state().plans.find(plan => plan.movieId === 'b');
    const replacement = { id: b.movieId, version: planVersion(b) };
    assert.equal((await store.schedule('d', firstDay, profile, { expected: '', replacement })).saved, true);
    assert.deepEqual(state().plans.map(plan => plan.movieId), ['a', 'c', 'd']);
    assert.equal((await store.schedule('b', firstDay, profile, { expected: '', replacement })).conflict, true);
});
