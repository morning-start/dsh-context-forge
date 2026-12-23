/**
 * 浏览器半边（DSH Client module）：设置页里的「压缩与记忆」一节。
 *
 * 页面布局（按用户要求）：
 *   ┌ 压缩算法 ────────────────────────────┐   ← 上面
 *   │ ◉ 失败优先抽取（FFE）  确定性 · 不调模型 │
 *   │   介绍…  擅长：…   ★ 推荐搭配：词面召回  │
 *   │ ○ 用户约束优先（UCF）  … 擅长：…        │
 *   └──────────────────────────────────────┘
 *   ┌ 记忆算法 ────────────────────────────┐   ← 下面
 *   │ ◉ 词面召回（LCR）      … ★ 推荐搭配：FFE │
 *   │ ○ 规则与偏好·近因召回（RPR） … 擅长：…   │
 *   └──────────────────────────────────────┘
 *   [保存] [恢复默认]  状态行
 *
 * 推荐规则：只有算法描述符里写了 pairedWith（成套匹配）的才显示「★ 推荐搭配」；
 * 普通算法不显示推荐，只显示「擅长：…」。数据全部来自 Host 的 /context-forge/api。
 *
 * 只用浏览器模块表里的 react（require('react')），不引第三方库；颜色继承宿主主题（不写死背景）。
 */
window.__ModuleLoader__.load({
  id: "@morning-start/dsh-context-forge",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const API = "/context-forge/api";
    const ROLE_LABELS = { goal: "目标", constraint: "约束", failure: "失败教训", unverified: "未验证", decision: "已定结论", user: "用户原话" };

    const CSS = [
      ".forge-root{color:inherit;font-size:13px;line-height:1.55}",
      ".forge-panel{display:flex;flex-direction:column;gap:18px;padding:4px 2px 18px}",
      ".forge-lead{margin:0;opacity:.78}",
      ".forge-section{display:flex;flex-direction:column;gap:10px}",
      ".forge-group{display:flex;flex-direction:column;gap:12px;padding-top:6px;border-top:1px solid rgba(127,127,127,.2)}",
      ".forge-group-title{font-size:16px;font-weight:700;margin:0}",
      ".forge-group-lead{margin:0;opacity:.78}",
      ".forge-section-title{display:flex;align-items:baseline;gap:8px;font-size:15px;font-weight:600;margin:0;padding-bottom:6px;border-bottom:1px solid rgba(127,127,127,.28)}",
      ".forge-section-sub{font-size:12px;font-weight:400;opacity:.62}",
      ".forge-card{display:flex;flex-direction:column;gap:6px;padding:12px 14px;border:1px solid rgba(127,127,127,.3);border-radius:10px;cursor:pointer;transition:border-color .12s,box-shadow .12s}",
      ".forge-card:hover{border-color:rgba(96,148,255,.65)}",
      ".forge-card-on{border-color:#4c8bf5;box-shadow:0 0 0 1px #4c8bf5 inset}",
      ".forge-card-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".forge-card-head input{accent-color:#4c8bf5;margin:0}",
      ".forge-title{font-size:14px;font-weight:600}",
      ".forge-id{font-size:11px;font-weight:400;opacity:.55;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}",
      ".forge-badges{margin-left:auto;font-size:11px;opacity:.68;white-space:nowrap}",
      ".forge-summary{margin:0}",
      ".forge-bestfor{font-size:12px;opacity:.8}",
      ".forge-guarantees{font-size:12px;opacity:.8}",
      ".forge-trigger{font-size:12px;opacity:.8}",
      ".forge-rec{font-size:12px;font-weight:600;color:#3f7fe8;background:rgba(76,139,245,.12);border-radius:6px;padding:3px 8px;align-self:flex-start}",
      ".forge-desc{font-size:12px;opacity:.72}",
      ".forge-empty{font-size:12px;opacity:.75;border:1px dashed rgba(127,127,127,.45);border-radius:8px;padding:8px 10px;line-height:1.5}",
      ".forge-last{font-size:12px;opacity:.85}",
      ".forge-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px}",
      ".forge-btn{font:inherit;padding:6px 16px;border-radius:8px;border:1px solid rgba(127,127,127,.4);cursor:pointer;background:transparent;color:inherit}",
      ".forge-btn:disabled{opacity:.5;cursor:default}",
      ".forge-btn-primary{background:#4c8bf5;border-color:#4c8bf5;color:#fff}",
      ".forge-status{font-size:12px;opacity:.85}",
      ".forge-foot{font-size:11px;opacity:.55}",
      ".forge-policy{display:flex;flex-direction:column;gap:12px}",
      ".forge-policy-group{display:flex;flex-direction:column;gap:6px;padding:8px 2px;border-left:2px solid rgba(127,127,127,.25);padding-left:10px}",
      ".forge-policy-title{font-size:13px;font-weight:600}",
      ".forge-policy-row{display:flex;align-items:center;gap:8px;font-size:12px;flex-wrap:wrap}",
      ".forge-policy-row input[type=checkbox]{accent-color:#4c8bf5;margin:0}",
      ".forge-num{font:inherit;font-size:12px;width:84px;padding:2px 6px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit}",
      ".forge-policy-hint{opacity:.55;font-size:11px}",
    ].join("\n");

    async function callApi(payload) {
      let res;
      try {
        res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      } catch (error) {
        return { ok: false, error: { message: "请求没发出去：" + String((error && error.message) || error) } };
      }
      try {
        return await res.json();
      } catch (error) {
        return { ok: false, error: { message: "响应不是 JSON（HTTP " + res.status + "）" } };
      }
    }

    function errorText(reply, fallback) {
      return (reply && reply.error && reply.error.message) || fallback;
    }

    function AlgorithmCard(props) {
      const { kind, algo, checked, onPick } = props;
      return h(
        "label",
        { className: "forge-card" + (checked ? " forge-card-on" : "") },
        h(
          "div",
          { className: "forge-card-head" },
          h("input", { type: "radio", name: "forge-" + kind, value: algo.id, checked: checked, onChange: function () { onPick(kind, algo.id); } }),
          h("span", { className: "forge-title" }, algo.title),
          h("span", { className: "forge-id" }, algo.id),
          h("span", { className: "forge-badges" }, (algo.deterministic ? "确定性" : "非确定性") + " · " + (algo.usesModel ? "会调用模型" : "不调用模型") + (algo.mode === "generative" ? " · 生成式" : " · 抽取式")),
        ),
        h("div", { className: "forge-summary" }, algo.summary),
        algo.bestFor && algo.bestFor.length ? h("div", { className: "forge-bestfor" }, "擅长：" + algo.bestFor.join(" · ")) : null,
        algo.guarantees && algo.guarantees.length ? h("div", { className: "forge-guarantees" }, "保证保留：" + algo.guarantees.map(function (r) { return ROLE_LABELS[r] || r; }).join(" · ")) : null,
        algo.autoTrigger ? h("div", { className: "forge-trigger" }, "自动触发阀位：" + Math.round(algo.autoTrigger.pressureThreshold * 100) + "%（" + (algo.autoTrigger.source === "algorithm" ? "算法自带" : "默认") + "）") : null,
        algo.recommendation ? h("div", { className: "forge-rec" }, "★ " + algo.recommendation.text) : null,
        algo.description ? h("div", { className: "forge-desc" }, algo.description) : null,
      );
    }

    function ToggleRow(props) {
      const { label, checked, onChange } = props;
      return h(
        "label",
        { className: "forge-policy-row" },
        h("input", { type: "checkbox", checked: Boolean(checked), onChange: function (e) { onChange(e.target.checked); } }),
        h("span", null, label),
      );
    }

    function NumberRow(props) {
      const { label, value, min, max, step, onChange } = props;
      return h(
        "label",
        { className: "forge-policy-row" },
        h("span", null, label),
        h("input", {
          type: "number",
          className: "forge-num",
          value: value === undefined || value === null ? "" : String(value),
          min: min,
          max: max,
          step: step || 1,
          onChange: function (e) {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) onChange(v);
          },
        }),
      );
    }

    function Panel() {
      const [state, setState] = React.useState(null);
      const [picked, setPicked] = React.useState(null);
      const [policy, setPolicy] = React.useState(null);
      const [status, setStatus] = React.useState("");
      const [busy, setBusy] = React.useState(false);

      const takePolicy = function (st) {
        if (!st || !st.ok) return;
        setPolicy({
          autoPolicy: Object.assign({}, st.autoPolicy),
          memoryAuto: Object.assign({}, st.memoryAuto),
          recall: Object.assign({}, st.recall),
        });
      };

      React.useEffect(function () {
        let alive = true;
        callApi({ action: "state" }).then(function (st) {
          if (!alive) return;
          if (st && st.ok) {
            setState(st);
            setPicked(st.selection);
            takePolicy(st);
          } else {
            setStatus("加载失败：" + errorText(st, "未知错误"));
          }
        });
        return function () {
          alive = false;
        };
      }, []);

      if (!state) {
        return h("div", { className: "forge-root" }, h("style", null, CSS), h("div", { className: "forge-panel" }, h("p", { className: "forge-lead" }, "压缩与记忆设置加载中… " + status)));
      }

      const catalog = state.catalog;

      const onPick = function (kind, id) {
        const next = {};
        next.compression = picked.compression;
        next.memory = picked.memory;
        if (picked.extraction) next.extraction = picked.extraction;
        next[kind] = id;
        setPicked(next);
        setStatus("");
      };

      const save = async function () {
        setBusy(true);
        setStatus("保存中…");
        const reply = await callApi({ action: "save", selection: picked });
        setBusy(false);
        if (reply && reply.ok) {
          setState(reply);
          setPicked(reply.selection);
          takePolicy(reply);
          setStatus("已保存：压缩 = " + reply.selection.compression + "，记忆 = " + reply.selection.memory + "，提取 = " + (reply.selection.extraction || "（不提取）"));
        } else {
          setStatus("保存失败：" + errorText(reply, "未知错误"));
        }
      };

      const reset = async function () {
        setBusy(true);
        setStatus("恢复中…");
        const reply = await callApi({ action: "reset" });
        setBusy(false);
        if (reply && reply.ok) {
          setState(reply);
          setPicked(reply.selection);
          takePolicy(reply);
          setStatus("已恢复默认（只重置算法选择，运行策略保留）。");
        } else {
          setStatus("恢复默认失败：" + errorText(reply, "未知错误"));
        }
      };

      const setPart = function (kind, patch) {
        setPolicy(function (prev) {
          return Object.assign({}, prev, { [kind]: Object.assign({}, prev[kind], patch) });
        });
        setStatus("");
      };

      const savePolicy = async function () {
        if (!policy) return;
        setBusy(true);
        setStatus("保存策略中…");
        const reply = await callApi({ action: "savePolicy", policy: policy });
        setBusy(false);
        if (reply && reply.ok) {
          takePolicy(reply);
          setStatus("运行策略已保存。");
        } else {
          setStatus("保存策略失败：" + errorText(reply, "未知错误"));
        }
      };

      const percentOf = function (ratio) {
        const n = Number(ratio);
        return Number.isFinite(n) ? Math.round(n * 100) : 35;
      };

      const policySection = policy
        ? h(
            "section",
            { className: "forge-section forge-policy", key: "forge-policy", "data-forge-policy": "true" },
            h("h4", { className: "forge-section-title" }, "运行策略", h("span", { className: "forge-section-sub" }, "什么时候自动工作；只放设置，不放状态")),
            h(
              "div",
              { className: "forge-policy-group" },
              h("div", { className: "forge-policy-title" }, "压缩"),
              h(ToggleRow, { label: "自动压缩", checked: policy.autoPolicy.enabled, onChange: function (v) { setPart("autoPolicy", { enabled: v }); } }),
              h(NumberRow, { label: "压力阀（%）", value: percentOf(policy.autoPolicy.defaultPressureThreshold), min: 1, max: 99, onChange: function (v) { setPart("autoPolicy", { defaultPressureThreshold: Math.min(99, Math.max(1, v)) / 100 }); } }),
              h(NumberRow, { label: "单次压缩超时（ms）", value: policy.autoPolicy.timeoutMs, min: 1, onChange: function (v) { setPart("autoPolicy", { timeoutMs: Math.max(1, Math.round(v)) }); } }),
              h(ToggleRow, { label: "允许调用模型的压缩算法自动运行（较慢；请把超时调大，例如 15000）", checked: policy.autoPolicy.modelAlgorithmsAllowed, onChange: function (v) { setPart("autoPolicy", { modelAlgorithmsAllowed: v }); } }),
            ),
            h(
              "div",
              { className: "forge-policy-group" },
              h("div", { className: "forge-policy-title" }, "记忆读取（召回）"),
              h(ToggleRow, { label: "自动召回", checked: policy.recall.enabled, onChange: function (v) { setPart("recall", { enabled: v }); } }),
              h(NumberRow, { label: "每次预算（tokens）", value: policy.recall.budgetTokens, min: 1, onChange: function (v) { setPart("recall", { budgetTokens: Math.max(1, Math.round(v)) }); } }),
              h(NumberRow, { label: "最多条数", value: policy.recall.limit, min: 1, onChange: function (v) { setPart("recall", { limit: Math.max(1, Math.round(v)) }); } }),
            ),
            h(
              "div",
              { className: "forge-policy-group" },
              h("div", { className: "forge-policy-title" }, "记忆写入（提取）"),
              h(ToggleRow, { label: "自动写入记忆", checked: policy.memoryAuto.enabled, onChange: function (v) { setPart("memoryAuto", { enabled: v }); } }),
              h(NumberRow, { label: "每 N 轮触发", value: policy.memoryAuto.afterTurns, min: 0, onChange: function (v) { setPart("memoryAuto", { afterTurns: Math.max(0, Math.round(v)) }); } }),
            ),
            h(
              "div",
              { className: "forge-actions" },
              h("button", { type: "button", className: "forge-btn forge-btn-primary", disabled: busy, onClick: savePolicy }, "保存策略"),
            ),
          )
        : null;

      const sectionHint = { compression: "先选压缩：怎么压、保住什么", memory: "再选记忆：下次怎么把记下的找回来", extraction: "最后选提取（可选）：把会话事件变成要写进记忆库的 claims" };

      return h(
        "div",
        { className: "forge-root" },
        h("style", null, CSS),
        h(
          "div",
          { className: "forge-panel" },
          h("p", { className: "forge-lead" }, "下面两组：压缩，以及记忆。记忆是同一份记忆的两个算法位：写入（提取器）把会话事件变成待写入的 claims，读取（召回器）按关键词把记下的找回来；不想自动写记忆就在「记忆提取」里选「不提取」。标了「★ 推荐搭配」的是成套匹配的组合；没标推荐的，看「擅长」挑合你场景的就行。"),
          (function () {
            const byKind = {};
            (catalog.sections || []).forEach(function (s) { byKind[s.kind] = s; });
            const renderSection = function (section, titleOverride) {
              if (!section) return null;
              return h(
                "section",
                { className: "forge-section", key: section.kind, "data-forge-section": section.kind },
                h("h4", { className: "forge-section-title" }, titleOverride || section.title, h("span", { className: "forge-section-sub" }, sectionHint[section.kind] || "")),
                section.kind === "extraction"
                  ? h(
                      "label",
                      { className: "forge-card" + (!picked || !picked.extraction ? " forge-card-on" : ""), key: "forge-extraction-off" },
                      h(
                        "div",
                        { className: "forge-card-head" },
                        h("input", { type: "radio", name: "forge-extraction", value: "", checked: !picked || !picked.extraction, onChange: function () { onPick("extraction", null); } }),
                        h("span", { className: "forge-title" }, "不提取（关闭记忆写入）"),
                        h("span", { className: "forge-badges" }, "显式关闭 = 不自动写入"),
                      ),
                    )
                  : null,
                section.algorithms.length === 0
                  ? h("div", { className: "forge-empty", "data-forge-empty": section.kind }, section.kind === "extraction" ? "还没有注册提取器（extraction provider）：写侧端口已在契约里（contract/provider.mjs 的 extraction），但内置算法里还没有实现——所以这一栏暂时没有可选项。" : "这个分组还没有算法。")
                  : section.algorithms.map(function (algo) {
                      return h(AlgorithmCard, { key: algo.id, kind: section.kind, algo: algo, checked: Boolean(picked && picked[section.kind] === algo.id), onPick: onPick });
                    }),
              );
            };
            return [
              renderSection(byKind.compression, "压缩算法"),
              h(
                "div",
                { className: "forge-group", key: "forge-memory-group" },
                h("h3", { className: "forge-group-title" }, "记忆"),
                h("p", { className: "forge-group-lead" }, "同一份记忆的两个算法位：写入（提取器）决定从会话事件里记什么，读取（召回器）决定以后怎么找回来。两个算法位仍是契约里的两个 kind（extraction / memory），可各选各的。"),
                renderSection(byKind.memory, "记忆算法 · 读取（召回）"),
                renderSection(byKind.extraction, "记忆提取 · 写入（提取）"),
              ),
            ];
          })(),
          h(
            "div",
            { className: "forge-actions" },
            h("button", { type: "button", className: "forge-btn forge-btn-primary", disabled: busy, onClick: save }, "保存"),
            h("button", { type: "button", className: "forge-btn", disabled: busy, onClick: reset }, "恢复默认"),
            h("span", { className: "forge-status", role: "status" }, status),
          ),
          policySection,
          h("div", { className: "forge-foot" }, "契约 v" + catalog.contractVersion + " · 默认 = 压缩 " + catalog.defaultSelection.compression + " / 记忆 " + catalog.defaultSelection.memory + " / 提取 " + (catalog.defaultSelection.extraction || "（不提取）") + " · 选择写入 context-forge.json"),
        ),
      );
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        ctx.slots.inject("settings.section", function () {
          return ctx.slots.register(
            {
              name: "settings.section",
              id: "context-forge",
              order: 60,
              label: function () {
                return "压缩与记忆";
              },
            },
            Panel,
          );
        });
      },
    };
  },
});
