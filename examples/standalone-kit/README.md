# 独立使用 SDK（不装 DSH / 不装宿主）

`run.mjs` 只 import SDK 的公开子路径（`contract/`、`flows`、`testing`），注入一个 registry 与端口，
在普通 Node 里跑完：自动压缩判定 → 召回 → 提取写库。

```bash
node examples/standalone-kit/run.mjs
```

看到 `"ok": true` 与 `"dshLoaded": false` 即说明：基础流程不依赖宿主、Cordis 或 DSH 进程。

真实项目里把 `createFakeHost()` 换成你自己的端口实现即可：

```js
import { createContextForgeEngine } from "@morning-start/dsh-context-forge-sdk/flows";
import { createFileStateStore } from "@morning-start/dsh-context-forge-sdk/infra";

const engine = createContextForgeEngine({
  registry,                                  // 你的算法注册表（createRegistry）
  config: { selection: { compression: "my-compressor", memory: "my-recall", extraction: "my-extractor" } },
  ports: {
    state: createFileStateStore({ dir: "/path/to/state" }),   // 或内存版
    store: myClaimStore,                     // { read(), write(claims) }
    clock: { now: () => Date.now() },
  },
});
```

完整分层与逐文件归属见 `docs/SDK.md`。
