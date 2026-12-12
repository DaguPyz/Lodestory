import assert from "node:assert/strict";
import test from "node:test";
import {deferred, loadAppRuntime} from "./helpers/appRuntimeFixture.mjs";

const {EngineCore, pluginsReady, createAppRuntime, PluginBatchDeactivationError} = loadAppRuntime();

function plugin(id, options = {}) {
  return {id, version: "1.0.0", requires: [], provides: [], activate() {}, ...options};
}

function provider(id, value = id) {
  return plugin(id, {provides: [id], activate(ctx) {ctx.provide(id, value);}});
}

test("only activation dependencies order the batch; runtime access opens before pluginsReady", async () => {
  const core = new EngineCore();
  const log = [];
  let readA;
  await core.start([
    plugin("A", {
      requires: ["b"], provides: ["a"],
      activate(ctx) {
        assert.equal(ctx.get("b"), 2);
        log.push("A");
        ctx.provide("a", 3);
        assert.throws(readA, /runtime service 'a'.*activating/);
      },
      deactivate() {log.push("-A");},
    }),
    plugin("B", {
      requires: ["c"], provides: ["b"],
      activate(ctx) {log.push("B"); ctx.provide("b", ctx.get("c") + 1);},
      deactivate() {log.push("-B");},
    }),
    plugin("C", {
      runtimeRequires: ["a"], provides: ["c"],
      activate(ctx) {
        log.push("C");
        ctx.provide("c", 1);
        readA = () => ctx.get("a");
        assert.throws(readA, /runtime service 'a'.*activating/);
        ctx.on(pluginsReady, () => log.push("ready:" + readA()));
      },
      deactivate() {log.push("-C");},
    }),
    plugin("D", {activate() {
      assert.equal(core.get("a"), 3);
      assert.throws(readA, /runtime service 'a'.*activating/);
      log.push("D");
    }}),
  ]);
  assert.deepEqual(log, ["C", "B", "A", "D", "ready:3"]);
  for (const id of ["A", "B", "C"]) await assert.rejects(core.unmount(id), /required by plugins/);
  await assert.rejects(core.unmountGroup(["A", "B"]), /required by plugins: 'C'/);
  await core.unmountGroup(["B", "C", "A"]);
  assert.deepEqual(log.slice(-3), ["-A", "-B", "-C"]);
  assert.throws(readA, /no longer active/);
  assert.equal(core.isMounted("D"), true);
  await core.unmountAll();
});

test("both phases require valid, distinct service IDs and providers before any activation", async () => {
  const core = new EngineCore();
  let count = 0;
  for (const [declaration, error] of [
    [{runtimeRequires: null}, /runtimeRequires.*array/],
    [{runtimeRequires: "b"}, /runtimeRequires.*array/],
    [{runtimeRequires: [" "]}, /non-empty/],
    [{runtimeRequires: ["b", "b"]}, /more than once/],
    [{requires: ["b"], runtimeRequires: ["b"]}, /both requires and runtimeRequires/],
    [{runtimeRequires: ["missing"]}, /missing.*no provider/],
  ]) {
    await assert.rejects(core.mountAll([
      plugin("independent", {activate() {count++;}}),
      plugin("a", declaration), provider("b"),
    ]), error);
  }
  await assert.rejects(core.mount(plugin("a", {runtimeRequires: ["b"], activate() {count++;}})), /b.*not registered/);
  assert.equal(count, 0);
});

test("an existing provider does not open runtime access early; declarations are snapshotted", async () => {
  const core = new EngineCore();
  await core.mount(provider("a"));
  await core.mount(provider("other"));
  await assert.rejects(core.mount(plugin("early", {
    runtimeRequires: ["a"], activate(ctx) {ctx.get("a");},
  })), /runtime service 'a'.*activating/);
  const keys = ["a"];
  let context;
  await core.mount(plugin("user", {
    runtimeRequires: keys,
    activate(ctx) {context = ctx; keys[0] = "other";},
  }));
  await assert.rejects(core.unmount("a"), /required by plugins: 'user'/);
  assert.equal(context.get("a"), "a");
  assert.throws(() => context.get("other"), /undeclared/);
  await core.mountAll([plugin("later", {activate() {assert.equal(context.get("a"), "a");}})]);
  await core.unmountAll();
});

test("failed activation never opens runtime access or leaves a dependency on a prior batch", async () => {
  const core = new EngineCore();
  await core.mount(provider("old"));
  let get;
  const removed = [];
  await assert.rejects(core.mountAll([
    plugin("consumer", {
      runtimeRequires: ["old", "late"],
      activate(ctx) {get = () => ctx.get("old");},
      deactivate() {removed.push("consumer");},
    }),
    plugin("late", {provides: ["late"], deactivate() {removed.push("late");}}),
  ]), /did not provide declared services/);
  assert.deepEqual(removed, ["late", "consumer"]);
  assert.throws(get, /no longer active/);
  await core.unmount("old");
});

test("group preflight protects both kinds of outside users before any stop hook", async () => {
  const core = new EngineCore();
  const events = [];
  await core.mountAll(["a", "b"].map(id => plugin(id, {
    runtimeRequires: [id === "a" ? "b" : "a"], provides: [id],
    activate(ctx) {
      ctx.provide(id, id);
      ctx.onStop({
        check(scope) {events.push("check:" + id + ":" + scope);},
        prepare() {events.push("prepare:" + id);},
        withdraw() {events.push("withdraw:" + id);},
      });
    },
    deactivate() {events.push("stop:" + id);},
  })));
  await assert.rejects(core.unmountGroup(["a", "unknown"]), /not mounted/);
  for (const phase of ["runtimeRequires", "requires"]) {
    await core.mount(plugin("outside", {[phase]: ["b"]}));
    await assert.rejects(core.unmountGroup(["a", "b"]), /required by plugins: 'outside'/);
    await core.unmount("outside");
  }
  assert.deepEqual(events, []);
  await core.unmountGroup(["b", "a"]);
  assert.deepEqual(events, ["check:b:plugin", "check:a:plugin", "prepare:b", "prepare:a",
    "withdraw:b", "withdraw:a", "stop:b", "stop:a"]);
});

test("failed group withdrawal preserves runtime access and dependency protection until retry", async () => {
  const core = new EngineCore();
  let get;
  let fail = true;
  let cancelled = false;
  await core.mountAll([
    plugin("consumer", {
      runtimeRequires: ["service"],
      activate(ctx) {
        get = () => ctx.get("service");
        ctx.onStop({cancel() {cancelled = true;}, withdraw() {
          assert.equal(get(), "service");
          if (fail) throw new Error("unsaved");
        }});
      },
    }),
    provider("service"),
  ]);
  await assert.rejects(core.unmountGroup(["consumer", "service"]), e => e.phase === "withdraw");
  assert.equal(cancelled, true);
  assert.equal(get(), "service");
  await assert.rejects(core.unmount("service"), /required by plugins/);
  fail = false;
  await core.unmountGroup(["consumer", "service"]);
  assert.throws(get, /no longer active/);
});

test("cached functions and frozen service methods stop accepting calls before any provider is released", async () => {
  const core = new EngineCore();
  const first = deferred();
  const second = deferred();
  const stopped = [];
  const service = Object.freeze({name: "test", run() {assert.equal(this, service); return first.promise;}});
  let get;
  await core.mountAll([
    plugin("user", {
      runtimeRequires: ["api", "fn"],
      activate(ctx) {get = key => ctx.get(key);},
      deactivate() {stopped.push("user");},
    }),
    plugin("host", {
      provides: ["api", "fn"],
      activate(ctx) {ctx.provide("api", service); ctx.provide("fn", () => second.promise);},
      deactivate() {stopped.push("host");},
    }),
  ]);
  const api = get("api");
  assert.equal(get("api"), api);
  const run = api.run;
  const fn = get("fn");
  const work = api.run();
  const other = fn();
  const stopping = core.unmountGroup(["host", "user"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.throws(() => get("api"), /stopping/);
  assert.throws(() => run(), /stopping/);
  assert.throws(() => fn(), /stopping/);
  await assert.rejects(core.mount(provider("new")), /unmounting/);
  first.resolve(42);
  assert.equal(await work, 42);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(stopped, []);
  second.resolve(Promise.reject(new Error("business error")));
  await assert.rejects(other, /business error/);
  await stopping;
  assert.deepEqual(stopped, ["host", "user"]);
  assert.throws(() => api.run(), /stopping/);
});

test("a single unmount drains nested runtime methods while preserving service receivers and array properties", async () => {
  const core = new EngineCore();
  const task = deferred();
  class Worker {
    #calls = 0;
    get calls() {return this.#calls;}
    start() {this.#calls++; return this;}
    finish() {return task.promise;}
  }
  const worker = new Worker();
  await core.mount(provider("api", Object.freeze({worker, names: Object.freeze(["one", "two"])})));
  let read;
  await core.mount(plugin("client", {runtimeRequires: ["api"], activate(ctx) {read = () => ctx.get("api");}}));
  const service = read();
  assert.equal(Array.isArray(service.names), true);
  assert.equal(JSON.stringify(service.names), '["one","two"]');
  assert.deepEqual(Object.keys(service), ["worker", "names"]);
  const chain = service.worker.start();
  assert.equal(chain, service.worker);
  assert.equal(chain.calls, 1);
  const finishing = chain.finish();
  const stopping = core.unmount("client");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(core.isMounted("client"), true);
  assert.throws(() => chain.start(), /stopping/);
  task.resolve();
  await Promise.all([finishing, stopping]);
  assert.equal(core.get("api").worker, worker);
  await core.unmount("api");
});

test("ready failure rolls back a live cycle and waits for its outstanding runtime calls", async () => {
  const core = new EngineCore();
  const work = deferred();
  const started = deferred();
  const stopped = [];
  const starting = core.start([
    plugin("one", {
      runtimeRequires: ["two"], provides: ["one"],
      activate(ctx) {
        ctx.provide("one", 1);
        ctx.on(pluginsReady, () => {ctx.get("two")(); started.resolve(); throw new Error("ready failed");});
      },
      deactivate() {stopped.push("one");},
    }),
    plugin("two", {
      requires: ["one"], provides: ["two"],
      activate(ctx) {ctx.provide("two", () => work.promise);},
      deactivate() {stopped.push("two");},
    }),
  ]);
  const failed = assert.rejects(starting, e => e.name === "EventDispatchError");
  await started.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(stopped, []);
  work.resolve();
  await failed;
  assert.deepEqual(stopped, ["two", "one"]);
});

test("dynamic batches, explicit group removal and app shutdown share the same lifecycle", async () => {
  const app = await createAppRuntime([]);
  const runtime = app.get("app/plugin-runtime");
  const pair = [
    plugin("a", {runtimeRequires: ["b"], provides: ["a"], activate(ctx) {ctx.provide("a", () => ctx.get("b"));}}),
    plugin("b", {requires: ["a"], provides: ["b"], activate(ctx) {ctx.provide("b", 7);}}),
  ];
  await runtime.mountAll(pair);
  assert.equal(app.get("a")(), 7);
  await app.unmountGroup(["a", "b"]);
  await runtime.mountAll(pair);
  await runtime.unmountGroup(["a", "b"]);
  await runtime.mountAll(pair);
  const stopping = app.stop();
  await assert.rejects(runtime.unmountGroup(["a", "b"]), /not available/);
  await assert.rejects(runtime.mountAll([]), /not available/);
  await stopping;
  assert.equal(runtime.getPluginVersion("b"), undefined);
});

test("group cleanup continues through deactivation errors and releases dependency records", async () => {
  const core = new EngineCore();
  await core.mount(provider("outside"));
  await core.mountAll([
    plugin("first", {runtimeRequires: ["second", "outside"]}),
    {...provider("second"), deactivate() {throw new Error("cleanup");}},
  ]);
  await assert.rejects(core.unmountGroup(["first", "second"]), e => e instanceof PluginBatchDeactivationError);
  assert.equal(core.isMounted("first"), false);
  assert.equal(core.isMounted("second"), false);
  await core.unmount("outside");
});
