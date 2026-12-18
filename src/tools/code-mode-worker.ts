import { parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { getQuickJS } from 'quickjs-emscripten';
import type { QuickJSDeferredPromise } from 'quickjs-emscripten';

const port = parentPort!;
const { source, duration } = workerData as { source: string; duration: number };
let interrupted = false;

async function run() {
  const QuickJS = await getQuickJS();
  using vm = QuickJS.newContext();
  let deadline = performance.now() + Math.min(duration, 1500);
  vm.runtime.setMemoryLimit(16 * 1024 * 1024);
  vm.runtime.setMaxStackSize(256 * 1024);
  vm.runtime.setInterruptHandler(() => {
    interrupted ||= performance.now() >= deadline;
    return interrupted;
  });
  const pending: { operation: string; json: string; promise: QuickJSDeferredPromise }[] = [];
  let reads = 0;
  using bridge = vm.newFunction('read', (name, args) => {
    if (++reads > 8 || vm.typeof(name) !== 'string' || vm.typeof(args) !== 'string')
      throw Error('invalid_call');
    const operation = vm.getString(name);
    const json = vm.getString(args);
    if (operation.length > 64 || Buffer.byteLength(json) > 8192) throw Error('invalid_call');
    const promise = vm.newPromise();
    pending.push({ operation, json, promise });
    return promise.handle;
  });
  using initialize = vm.unwrapResult(
    vm.evalCode(`(read) => {
    const parse = JSON.parse;
    const stringify = JSON.stringify;
    Object.defineProperty(globalThis, 'callTool', {
      value: async (name, args = {}) => parse(await read(name, stringify(args))),
    });
    return stringify;
  }`),
  );
  using serialize = vm.unwrapResult(vm.callFunction(initialize, vm.undefined, bridge));
  try {
    using task = vm.unwrapResult(vm.evalCode('(async () => {\n' + source + '\n})()'));
    for (;;) {
      const executed = vm.runtime.executePendingJobs(64);
      if (executed.error) {
        executed.error.dispose();
        throw Error('guest_error');
      }
      if (vm.runtime.hasPendingJob()) throw Error('job_limit');
      const result = vm.getPromiseState(task);
      if (result.type === 'rejected') {
        result.error.dispose();
        throw Error('guest_error');
      }
      if (result.type === 'fulfilled') {
        using value = result.value === task ? undefined : result.value;
        if (pending.length) throw Error('pending_read');
        using encoded = vm.unwrapResult(vm.callFunction(serialize, vm.undefined, value ?? task));
        if (vm.typeof(encoded) !== 'string') throw Error('invalid_result');
        const text = vm.getString(encoded);
        if (Buffer.byteLength(text) > 8192) throw Error('result_limit');
        return text;
      }
      const read = pending.shift();
      if (!read) throw Error('pending_result');
      using promise = read.promise;
      port.postMessage({ kind: 'read', operation: read.operation, json: read.json });
      const cpuTimeLeft = deadline - performance.now();
      const [response] = await once(port, 'message');
      deadline = performance.now() + cpuTimeLeft;
      using reply = vm.newString(String(response));
      promise.resolve(reply);
    }
  } finally {
    for (const { promise } of pending) promise.dispose();
  }
}

void run().then(
  (text) => port.postMessage({ kind: 'done', text }),
  () => port.postMessage({ kind: interrupted ? 'compute_limit' : 'failed' }),
);
