/**
 * 浏览器半边（DSH Client module）：左侧「压缩与记忆」放算法选择；设置弹窗里的
 * 「压缩与记忆」一节放全局运行策略 / 模型配置 / 生命周期诊断。
 *
 * 页面布局（按用户要求：首屏卡片只放短介绍与特征标签；完整介绍进详情页）：
 *   左侧 main：压缩算法 / 记忆算法 / 记忆提取（卡片网格）
 *     每张卡：标题 + id + 特征标签（确定性 / 是否调用模型 / 形态 / 对象会话 …）+ 一句简介 + 展开提示
 *     点卡片 → 算法详情页：完整简介 / 擅长 / 保证保留 / 推荐搭配 / 执行形态 / 参数
 *   [保存] [恢复默认]（算法选择）
 *
 *   设置 section（settings.section）：运行策略 → 模型配置 → 生命周期诊断。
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
    const LIFECYCLE_ORDER = ["experimental", "stable", "recommended", "deprecated", "retired"];
    const LIFECYCLE_LABELS = { experimental: "实验", stable: "稳定", recommended: "推荐", deprecated: "弃用", retired: "退役" };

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
      ".forge-no-extraction{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:400;opacity:.85;cursor:pointer;white-space:nowrap}",
      ".forge-no-extraction input{accent-color:#4c8bf5;margin:0}",
      ".forge-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px;align-items:stretch}",
      ".forge-card{display:flex;flex-direction:column;gap:8px;padding:14px 16px;border:1px solid rgba(127,127,127,.3);border-radius:12px;cursor:default;transition:border-color .12s,box-shadow .12s;min-width:0}",
      ".forge-card:hover{border-color:rgba(96,148,255,.65)}",
      ".forge-card-on{border-color:#4c8bf5;box-shadow:0 0 0 1px #4c8bf5 inset}",
      ".forge-card-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".forge-card-head input{accent-color:#4c8bf5;margin:0}",
      ".forge-card-select{display:flex;flex-direction:column;gap:8px;cursor:pointer;border-radius:8px;margin:-6px -8px;padding:6px 8px}",
      ".forge-card-detail{display:flex;flex-direction:column;gap:8px;cursor:pointer;border-radius:8px;margin:-4px -8px;padding:4px 8px}",
      ".forge-title{font-size:14px;font-weight:600}",
      ".forge-id{font-size:11px;font-weight:400;opacity:.55;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}",
      ".forge-badges{margin-left:auto;font-size:11px;opacity:.68;white-space:nowrap}",
      ".forge-tags{display:flex;flex-wrap:wrap;gap:5px}",
      ".forge-tag{display:inline-block;font-size:11px;line-height:1.5;padding:1px 8px;border-radius:999px;border:1px solid rgba(127,127,127,.35);opacity:.88;white-space:nowrap}",
      ".forge-tag-rec{color:#3f7fe8;border-color:rgba(76,139,245,.45);background:rgba(76,139,245,.08)}",
      ".forge-summary{margin:0}",
      ".forge-bestfor{font-size:12px;opacity:.8}",
      ".forge-guarantees{font-size:12px;opacity:.8}",
      ".forge-trigger{font-size:12px;opacity:.8}",
      ".forge-session{font-size:12px;opacity:.8}",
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
      ".forge-policy-row .forge-input{flex:0 1 220px;min-width:140px}",
      ".forge-num{font:inherit;font-size:12px;width:84px;padding:2px 6px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit}",
      ".forge-policy-hint{opacity:.55;font-size:11px}",
      ".forge-view{color:inherit;font-size:13px;line-height:1.55;padding:18px 22px 28px;max-width:1000px;margin:0 auto;box-sizing:border-box}",
      ".forge-view-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}",
      ".forge-view-title{font-size:18px;font-weight:700;margin:0}",
      ".forge-view-sub{font-size:12px;opacity:.66;margin-top:3px;word-break:break-all}",
      ".forge-view-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".forge-view-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:12px;margin-top:14px;align-items:start}",
      ".forge-view-card{border:1px solid rgba(127,127,127,.28);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:7px;min-width:0}",
      ".forge-view-card-title{display:flex;align-items:baseline;gap:8px;margin:0 0 2px;font-size:14px;font-weight:600;flex-wrap:wrap}",
      ".forge-view-meta{font-size:11px;opacity:.58;font-weight:400;word-break:break-word}",
      ".forge-kv{display:flex;gap:8px;font-size:12px;line-height:1.55}",
      ".forge-kv-k{flex:0 0 62px;opacity:.6}",
      ".forge-kv-v{flex:1 1 auto;min-width:0;word-break:break-word}",
      ".forge-hint{font-size:12px;color:#3f7fe8;background:rgba(76,139,245,.1);border-radius:6px;padding:5px 8px;line-height:1.5;word-break:break-word}",
      ".forge-badge{display:inline-block;font-size:11px;padding:1px 7px;border-radius:9px;border:1px solid rgba(127,127,127,.35);opacity:.9;white-space:nowrap}",
      ".forge-badge-on{color:#2f7d4f;border-color:rgba(47,125,79,.45);background:rgba(47,125,79,.08)}",
      ".forge-badge-off{color:#a05a3a;border-color:rgba(160,90,58,.45);background:rgba(160,90,58,.08)}",
      ".forge-badge-src{color:#3f7fe8;border-color:rgba(76,139,245,.45);background:rgba(76,139,245,.08)}",
      ".forge-mem-row{display:flex;flex-direction:column;gap:3px;padding:8px 0;border-top:1px solid rgba(127,127,127,.16)}",
      ".forge-mem-row:first-of-type{border-top:none}",
      ".forge-mem-top{display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
      ".forge-mem-text{font-size:13px;white-space:pre-wrap;word-break:break-word}",
      ".forge-mem-meta{font-size:11px;opacity:.62;display:flex;gap:10px;flex-wrap:wrap;word-break:break-word}",
      ".forge-mem-actions{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}",
      ".forge-btn-sm{font:inherit;font-size:11px;padding:2px 9px;border-radius:6px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit;cursor:pointer}",
      ".forge-btn-sm:disabled{opacity:.45;cursor:default}",
      ".forge-mem-form{display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
      ".forge-input{font:inherit;font-size:12px;padding:4px 8px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit;min-width:180px;flex:1 1 180px}",
      ".forge-select{font:inherit;font-size:12px;padding:4px 8px;border-radius:6px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit}",
      ".forge-empty-state{font-size:12px;opacity:.72;border:1px dashed rgba(127,127,127,.4);border-radius:8px;padding:10px 12px;line-height:1.6}",
      // 左侧 main 只放算法选择；运行策略 / 模型配置 / 生命周期诊断在 settings.section
      ".forge-main{flex:1 1 auto;min-height:0;height:100%;overflow-y:auto;box-sizing:border-box}",
      ".forge-main-inner{max-width:960px;margin:0 auto;padding:24px 28px 40px;box-sizing:border-box}",
      ".forge-main-head{display:flex;flex-direction:column;gap:4px;margin-bottom:14px}",
      ".forge-main-title{font-size:20px;font-weight:700;margin:0}",
      ".forge-main-sub{font-size:12px;opacity:.64}",
      // 卡片：整卡可点 → 进该算法详情；radio 仍单独负责选择
      ".forge-card-foot{display:flex;align-items:center;gap:8px;margin-top:2px}",
      ".forge-card-open{margin-left:auto;font-size:12px;color:#3f7fe8;white-space:nowrap}",
      ".forge-card-custom{font-size:11px;font-weight:600;color:#3f7fe8;background:rgba(76,139,245,.12);border-radius:6px;padding:2px 8px;white-space:nowrap}",
      // 算法详情页（每张卡点进去后的参数表单）
      ".forge-detail{display:flex;flex-direction:column;gap:14px}",
      ".forge-detail-back{align-self:flex-start;margin-bottom:2px}",
      ".forge-detail-head{display:flex;flex-direction:column;gap:6px}",
      ".forge-detail-title{font-size:20px;font-weight:700;margin:0;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}",
      ".forge-detail-badges{font-size:12px;opacity:.68}",
      ".forge-detail-section{display:flex;flex-direction:column;gap:10px;padding-top:12px;border-top:1px solid rgba(127,127,127,.22)}",
      ".forge-detail-field{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border:1px solid rgba(127,127,127,.25);border-radius:10px}",
      ".forge-detail-field-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
      ".forge-detail-label{font-size:13px;font-weight:600}",
      ".forge-detail-hint{font-size:11px;opacity:.6;line-height:1.5}",
      ".forge-detail-unit{font-size:12px;opacity:.65}",
      ".forge-detail-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:2px}",
      // v2.5：算法生命周期 / 领域标签 / 迁移提示
      ".forge-lifecycle-badge{display:inline-block;font-size:11px;font-weight:600;line-height:1.5;padding:1px 8px;border-radius:999px;border:1px solid rgba(127,127,127,.4);white-space:nowrap}",
      ".forge-lifecycle-recommended{color:#2f7d4f;border-color:rgba(47,125,79,.5);background:rgba(47,125,79,.1)}",
      ".forge-lifecycle-stable{color:#3f7fe8;border-color:rgba(76,139,245,.45);background:rgba(76,139,245,.08)}",
      ".forge-lifecycle-experimental{color:#8b6b1f;border-color:rgba(139,107,31,.45);background:rgba(139,107,31,.08)}",
      ".forge-lifecycle-deprecated{color:#a05a3a;border-color:rgba(160,90,58,.5);background:rgba(160,90,58,.1)}",
      ".forge-lifecycle-retired{color:#777;border-color:rgba(127,127,127,.4);background:rgba(127,127,127,.1)}",
      ".forge-card-deprecated{opacity:.82;border-style:dashed}",
      ".forge-algo-groups{display:flex;flex-direction:column;gap:14px}",
      ".forge-algo-group{display:flex;flex-direction:column;gap:8px}",
      ".forge-algo-group-title{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;opacity:.74}",
      ".forge-group-count{font-size:11px;font-weight:400;opacity:.6}",
      ".forge-group-deprecated>summary{cursor:pointer;font-size:12px;opacity:.7;padding:2px 0}",
      ".forge-migration{font-size:12px;line-height:1.55;color:#8a4b22;background:rgba(160,90,58,.1);border:1px solid rgba(160,90,58,.35);border-radius:8px;padding:8px 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
      ".forge-migration-warn{color:#8a4b22}",
      ".forge-tag-domain{color:#3f7fe8;border-color:rgba(76,139,245,.35);background:rgba(76,139,245,.06)}",
      ".forge-avoidfor{font-size:12px;opacity:.78}",
      ".forge-lifecycle-steps{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;padding:6px 8px;border:1px solid rgba(127,127,127,.25);border-radius:8px;background:rgba(127,127,127,.04)}",
      ".forge-lifecycle-step{opacity:.45;padding:1px 6px;border-radius:999px;white-space:nowrap}",
      ".forge-lifecycle-step-on{opacity:1;font-weight:600;border:1px solid rgba(76,139,245,.45);background:rgba(76,139,245,.12)}",
      ".forge-lifecycle-arrow{opacity:.3}",
      ".forge-lifecycle-meta{font-size:11px;opacity:.62}",
      ".forge-lifecycle-note{font-size:12px;opacity:.8}",
      ".forge-selected-warning{font-size:12px;line-height:1.5;color:#8a4b22}",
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

    const COMPRESS_REASON = {
      compressed: "已压缩",
      "below-pressure-threshold": "低于压力阀，暂不压缩",
      "model-algorithm-not-allowed": "所选算法会调用模型，但未允许模型算法自动运行",
      "min-steps-cooldown": "冷却中（离上次压缩的步数不够）",
      "growth-floor-not-met": "增长未到闸值",
      "yield-to-native-compaction": "水位较高，让路给原生压缩",
      "max-runs-reached": "本会话自动压缩次数已用完",
      "suspended-no-benefit": "连续无收益，自动压缩已暂停",
      disabled: "自动压缩已关闭",
      timeout: "算法超时",
      "algorithm-error": "算法抛错",
      "digest-invalid": "摘要未通过契约校验",
      "digest-empty": "摘要为空（不替换）",
      "covers-mismatch": "摘要覆盖区间不匹配（不替换）",
      "not-enough-net-saving": "净省不够（不替换）",
      "duplicate-digest": "同样的摘要已在上下文里",
      "plan-unavailable": "当前没有可压缩的区间",
      "no-scoped-events": "可压区间里没有事件",
      "no-events": "会话还没有事件",
      "selection-unknown": "选中的压缩算法不可用",
      "apply-failed": "宿主未接受替换",
      "cannot-apply": "当前会话不支持替换",
    };

    const RECALL_SKIP = {
      disabled: "自动召回已关闭",
      "no-query": "本步没有真人消息",
      "no-scope": "会话没有工作区（cwd 为空）",
      "no-store": "记忆库还没有建立",
      "empty-store": "记忆库里还没有记忆",
      "all-injected": "可见记忆都已在本会话注入过",
      "no-usable-claims": "可见记忆的适用条件（file-exists）都不成立",
      "no-memory-algorithm": "没有选记忆算法",
      "unknown-memory-algorithm": "选中的记忆算法不可用",
      "no-memory-runner": "记忆算法没有 run",
      "store-error": "记忆库读取失败",
      "algorithm-error": "召回算法抛错",
      "invalid-recall": "召回结果未通过契约校验",
    };

    function agoText(at) {
      const t = Number(at);
      if (!Number.isFinite(t) || t <= 0) return "";
      const d = Date.now() - t;
      if (d < 0) return "刚刚";
      if (d < 60e3) return Math.max(1, Math.round(d / 1e3)) + " 秒前";
      if (d < 3600e3) return Math.round(d / 60e3) + " 分钟前";
      if (d < 86400e3) return Math.round(d / 3600e3) + " 小时前";
      return Math.round(d / 86400e3) + " 天前";
    }

    function shortSid(sid) {
      const s = String(sid ?? "");
      return s.length > 26 ? s.slice(0, 14) + "…" + s.slice(-6) : s;
    }

    function algoTags(algo) {
      const tags = [];
      tags.push(algo.deterministic ? "确定性" : "非确定性");
      tags.push(algo.usesModel ? "会调用模型" : "不调用模型");
      tags.push(algo.mode === "generative" ? "生成式" : "抽取式");
      if (algo.lossless === true) tags.push("无损");
      if (algo.session && algo.session.form === "object") tags.push("对象会话");
      if (algo.recommendation && lifecycleStage(algo) !== "deprecated") tags.push("★ 有搭配");
      return tags;
    }

    function cardTags(algo) {
      const tags = Array.isArray(algo.tags) ? algo.tags.slice(0, 4) : [];
      if (algo.recommendation && lifecycleStage(algo) !== "deprecated") tags.push("★ 有搭配");
      if (tags.length === 0) return algoTags(algo).slice(0, 4);
      return tags;
    }

    function sessionText(algo) {
      const s = algo && algo.session;
      if (!s) return "";
      if (s.form !== "object") return "执行形态：函数式（run，无会话生命周期钩子）";
      const req = Array.isArray(s.required) ? s.required : [];
      const opt = Array.isArray(s.optional) ? s.optional : [];
      return "执行形态：对象会话（createSession）· 必需：" + (req.join(" / ") || "—") + " · 可选生命周期：" + (opt.join(" / ") || "—") + "（按会话对象实际实现）";
    }

    function lifecycleOf(algo) {
      const lc = algo && algo.lifecycle;
      return lc && typeof lc === "object" ? lc : { stage: "stable" };
    }

    function lifecycleStage(algo) {
      const stage = lifecycleOf(algo).stage;
      return LIFECYCLE_LABELS[stage] ? stage : "stable";
    }

    function LifecycleBadge(props) {
      const stage = lifecycleStage(props.algo);
      const label = LIFECYCLE_LABELS[stage] || stage;
      return h("span", {
        className: "forge-lifecycle-badge forge-lifecycle-" + stage,
        "data-forge-lifecycle": stage,
        title: "生命周期：" + label,
      }, label);
    }

    function DomainTags(props) {
      const { algo, kind } = props;
      const tags = Array.isArray(algo.tags) ? algo.tags : [];
      if (tags.length === 0) return null;
      return h(
        "div",
        { className: "forge-tags forge-domain-tags", "data-forge-domain-tags": kind + ":" + algo.id },
        tags.map(function (tag) { return h("span", { key: tag, className: "forge-tag forge-tag-domain" }, tag); }),
      );
    }

    function LifecycleSteps(props) {
      const { algo } = props;
      const lc = lifecycleOf(algo);
      const current = lifecycleStage(algo);
      return h(
        "div",
        { className: "forge-lifecycle-steps", "data-forge-lifecycle-steps": algo.id },
        LIFECYCLE_ORDER.map(function (stage, index) {
          return [
            index > 0 ? h("span", { key: "arrow-" + stage, className: "forge-lifecycle-arrow" }, "→") : null,
            h("span", {
              key: stage,
              className: "forge-lifecycle-step" + (stage === current ? " forge-lifecycle-step-on" : ""),
              "data-forge-lifecycle-step": stage,
            }, LIFECYCLE_LABELS[stage] || stage),
          ];
        }),
        h("span", { className: "forge-lifecycle-meta" }, lc.since ? "自 " + lc.since : ""),
      );
    }

    function lifecycleSummaryText(report) {
      if (!report || report.ok !== true) return "";
      const host = report.host || {};
      const store = report.store || {};
      const verify = store.verify || {};
      const features = report.features || {};
      const problems = Array.isArray(report.config && report.config.problems) ? report.config.problems : [];
      const mark = function (v) { return v === true ? "✓" : v === false ? "✗" : "?"; };
      const parts = [
        "配置：" + (problems.length > 0 ? "有 " + problems.length + " 个问题" : "正常"),
        "记忆库：" + (store.exists ? (verify.ok ? "校验通过" : "校验失败") + "（" + (Number(verify.claims) || 0) + " 条）" : "未初始化"),
        "主机前提：tokenMeter " + mark(host.tokenMeter) + " · hooks " + mark(host.hooks) + " · tools " + mark(host.tools),
        "功能：压缩 " + (features.compression && features.compression.enabled ? "开" : "关") + " · 召回 " + (features.recall && features.recall.enabled ? "开" : "关") + " · 提取 " + (features.extraction && features.extraction.enabled ? "开" : "关"),
      ];
      if (problems.length > 0) {
        parts.push("问题：" + problems.slice(0, 2).map(function (p) { return p.message || p.code; }).join("；"));
      }
      if (store.exists && verify.ok !== true && Array.isArray(verify.errors) && verify.errors.length > 0) {
        parts.push("记忆库问题：" + verify.errors.slice(0, 2).map(function (e) { return e.message || e.code; }).join("；"));
      }
      return parts.join("；");
    }

    /**
     * 算法卡片：上半区（标题 / id / 标签，即「选这个算法」的区域）整块负责选中；
     * 下半区（摘要 + 「点开调整参数」）才进入该算法的详情/参数页。
     * customizedCount > 0 时显示「已自定义 N 项」。伪卡片（不提取）不走这里。
     */
    function AlgorithmCard(props) {
      const { kind, algo, checked, onPick, onOpen, customizedCount } = props;
      const hasSettings = Array.isArray(algo.settings) && algo.settings.length > 0;
      const pick = function () {
        if (typeof onPick === "function") onPick(kind, algo.id);
      };
      const open = function () {
        if (typeof onOpen === "function") onOpen(kind, algo.id);
      };
      return h(
        "div",
        {
          className: "forge-card" + (checked ? " forge-card-on" : "") + (lifecycleStage(algo) === "deprecated" ? " forge-card-deprecated" : ""),
        },
        h(
          "div",
          {
            className: "forge-card-select",
            role: "button",
            tabIndex: 0,
            "data-forge-select": kind + ":" + algo.id,
            "aria-pressed": checked ? "true" : "false",
            onClick: pick,
            onKeyDown: function (e) {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                pick();
              }
            },
          },
          h(
            "div",
            { className: "forge-card-head" },
            h("input", {
              type: "radio",
              name: "forge-" + kind,
              value: algo.id,
              checked: checked,
              onClick: function (e) { e.stopPropagation(); },
              onChange: function () { onPick(kind, algo.id); },
            }),
            h("span", { className: "forge-title" }, algo.title),
            h("span", { className: "forge-id" }, algo.id),
            h(LifecycleBadge, { algo: algo }),
            customizedCount > 0
              ? h("span", { className: "forge-card-custom", "data-forge-customized": String(customizedCount) }, "已自定义 " + customizedCount + " 项")
              : null,
          ),
          h(
            "div",
            { className: "forge-tags", "data-forge-tags": kind + ":" + algo.id },
            cardTags(algo).map(function (tag) {
              return h("span", { key: tag, className: "forge-tag" + (tag.indexOf("★") === 0 ? " forge-tag-rec" : "") }, tag);
            }),
          ),
          lifecycleStage(algo) === "deprecated"
            ? h("div", { className: "forge-selected-warning", "data-forge-replaced-by": lifecycleOf(algo).replacedBy || "" },
                (lifecycleOf(algo).replacedBy ? "替代：" + lifecycleOf(algo).replacedBy : "已弃用") + (lifecycleOf(algo).removeAfter ? " · 计划退役 " + lifecycleOf(algo).removeAfter : ""))
            : null,
        ),
        h(
          "div",
          {
            className: "forge-card-detail",
            role: "button",
            tabIndex: 0,
            "data-forge-open": kind + ":" + algo.id,
            onClick: open,
            onKeyDown: function (e) {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                open();
              }
            },
          },
          algo.summary ? h("div", { className: "forge-summary" }, algo.summary) : null,
          h("div", { className: "forge-card-foot" }, h("span", { className: "forge-card-open" }, hasSettings ? "点开调整参数 ›" : "点开查看详情 ›")),
        ),
      );
    }

    /** 一个设置字段的输入控件（按 schema.type 出 number / boolean / select；只受控，不自己存值）。 */
    function SettingField(props) {
      const { field, value, onChange } = props;
      let control;
      if (field.type === "boolean") {
        control = h(
          "label",
          { className: "forge-detail-field-row" },
          h("input", { type: "checkbox", checked: Boolean(value), onChange: function (e) { onChange(e.target.checked); } }),
          h("span", { className: "forge-detail-label" }, field.label),
        );
      } else if (field.type === "select") {
        control = h(
          "label",
          { className: "forge-detail-field-row" },
          h("span", { className: "forge-detail-label" }, field.label),
          h(
            "select",
            {
              className: "forge-select",
              value: String(value),
              onChange: function (e) {
                const raw = e.target.value;
                const hit = (field.options || []).filter(function (o) { return String(o.value) === raw; })[0];
                if (hit) onChange(hit.value);
              },
            },
            (field.options || []).map(function (o) { return h("option", { key: String(o.value), value: String(o.value) }, o.label); }),
          ),
        );
      } else {
        control = h(
          "label",
          { className: "forge-detail-field-row" },
          h("span", { className: "forge-detail-label" }, field.label),
          h("input", {
            type: "number",
            className: "forge-num",
            value: value === undefined || value === null ? "" : String(value),
            min: field.min,
            max: field.max,
            step: field.step || (field.integer ? 1 : "any"),
            onChange: function (e) {
              const raw = e.target.value;
              if (raw === "" || raw === "-") return;
              const n = Number(raw);
              if (Number.isFinite(n)) onChange(n);
            },
          }),
          field.unit ? h("span", { className: "forge-detail-unit" }, field.unit) : null,
        );
      }
      return h(
        "div",
        { className: "forge-detail-field", "data-forge-setting": field.key },
        control,
        field.hint ? h("div", { className: "forge-detail-hint" }, field.hint) : null,
      );
    }

    /**
     * 算法详情页（v1.9.10）：从卡片点进来。
     * · 上半：标题 / 徽章 / 简介 / 擅长 / 保证保留 / 推荐 / 说明；
     * · 下半：按 algo.settings schema 生成参数表单（number / boolean / select）→ saveAlgorithmSettings / resetAlgorithmSettings；
     * · 保存/恢复成功后把完整 state 交回父级（onState）→ 父级刷新 algorithmSettings、卡片上的「已自定义 N 项」即时更新。
     */
    function AlgorithmDetail(props) {
      const { kind, algo, values, onBack, onState } = props;
      const [draft, setDraft] = React.useState(function () { return Object.assign({}, values); });
      const [busy, setBusy] = React.useState(false);
      const [message, setMessage] = React.useState("");
      const schema = Array.isArray(algo.settings) ? algo.settings : [];
      const defaults = {};
      schema.forEach(function (f) { defaults[f.key] = f.default; });
      const customizedCount = schema.filter(function (f) { return values && values[f.key] !== f.default; }).length;
      const dirty = schema.some(function (f) { return draft[f.key] !== values[f.key]; });

      const save = async function () {
        setBusy(true);
        setMessage("保存中…");
        const reply = await callApi({ action: "saveAlgorithmSettings", kind: kind, id: algo.id, settings: draft });
        setBusy(false);
        if (reply && reply.ok) {
          if (typeof onState === "function") onState(reply);
          const next = reply.algorithmSettings && reply.algorithmSettings[kind] && reply.algorithmSettings[kind][algo.id];
          setDraft(Object.assign({}, next || draft));
          setMessage("已保存：只对「" + algo.title + "」生效，下一次运行时生效。");
        } else {
          setMessage("保存失败：" + errorText(reply, "未知错误"));
        }
      };

      const reset = async function () {
        setBusy(true);
        setMessage("恢复中…");
        const reply = await callApi({ action: "resetAlgorithmSettings", kind: kind, id: algo.id });
        setBusy(false);
        if (reply && reply.ok) {
          if (typeof onState === "function") onState(reply);
          const next = reply.algorithmSettings && reply.algorithmSettings[kind] && reply.algorithmSettings[kind][algo.id];
          setDraft(Object.assign({}, next || defaults));
          setMessage("已恢复这个算法的默认参数。");
        } else {
          setMessage("恢复失败：" + errorText(reply, "未知错误"));
        }
      };

      return h(
        "div",
        { className: "forge-root forge-detail", "data-forge-detail": kind + ":" + algo.id },
        h("button", { type: "button", className: "forge-btn forge-btn-sm forge-detail-back", onClick: onBack }, "← 返回配置"),
        h(
          "div",
          { className: "forge-detail-head" },
          h("h3", { className: "forge-detail-title" }, algo.title, h("span", { className: "forge-id" }, algo.id), h(LifecycleBadge, { algo: algo })),
          h(
            "div",
            { className: "forge-detail-badges forge-tags", "data-forge-detail-tags": kind + ":" + algo.id },
            algoTags(algo).map(function (tag) {
              return h("span", { key: tag, className: "forge-tag" + (tag.indexOf("★") === 0 ? " forge-tag-rec" : "") }, tag);
            }),
          ),
          h(DomainTags, { algo: algo, kind: kind }),
          h(LifecycleSteps, { algo: algo }),
          lifecycleOf(algo).replacedBy
            ? h("div", { className: "forge-migration", "data-forge-migration": kind + ":" + algo.id },
                h("span", { className: "forge-migration-warn" },
                  "当前状态：" + LIFECYCLE_LABELS[lifecycleStage(algo)] + (lifecycleOf(algo).since ? "（自 " + lifecycleOf(algo).since + "）" : "") +
                  " · 替代：" + lifecycleOf(algo).replacedBy +
                  (lifecycleOf(algo).removeAfter ? " · 计划退役 " + lifecycleOf(algo).removeAfter : "")),
              )
            : null,
          lifecycleOf(algo).note ? h("div", { className: "forge-lifecycle-note" }, "说明：" + lifecycleOf(algo).note) : null,
          h("p", { className: "forge-lead" }, algo.summary || ""),
          sessionText(algo) ? h("div", { className: "forge-session", "data-forge-session": algo.session.form }, sessionText(algo)) : null,
          algo.description ? h("p", { className: "forge-desc" }, algo.description) : null,
          algo.bestFor && algo.bestFor.length ? h("div", { className: "forge-bestfor" }, "擅长：" + algo.bestFor.join(" · ")) : null,
          algo.avoidFor && algo.avoidFor.length ? h("div", { className: "forge-avoidfor" }, "不适合：" + algo.avoidFor.join(" · ")) : null,
          algo.guarantees && algo.guarantees.length ? h("div", { className: "forge-guarantees" }, "保证保留：" + algo.guarantees.map(function (r) { return ROLE_LABELS[r] || r; }).join(" · ")) : null,
          algo.autoTrigger ? h("div", { className: "forge-trigger" }, "自动触发阀位：" + Math.round(algo.autoTrigger.pressureThreshold * 100) + "%（" + (algo.autoTrigger.source === "algorithm" ? "算法自带" : "默认") + "）") : null,
          lifecycleStage(algo) !== "deprecated" && algo.recommendation ? h("div", { className: "forge-rec" }, "★ " + algo.recommendation.text) : null,
        ),
        h(
          "section",
          { className: "forge-detail-section", "data-forge-settings": "true" },
          h("h4", { className: "forge-section-title" }, "这个算法的设置", h("span", { className: "forge-section-sub" }, "只作用于「" + algo.title + "」；保存后下一次运行生效")),
          schema.length === 0
            ? h("div", { className: "forge-empty" }, "这个算法没有声明可调参数（settings schema 为空）。")
            : schema.map(function (f) {
                return h(SettingField, {
                  key: f.key,
                  field: f,
                  value: draft[f.key],
                  onChange: function (v) {
                    setDraft(function (prev) { const next = Object.assign({}, prev); next[f.key] = v; return next; });
                    setMessage("");
                  },
                });
              }),
          schema.length > 0
            ? h(
                "div",
                { className: "forge-detail-actions" },
                h("button", { type: "button", className: "forge-btn forge-btn-primary", disabled: busy || !dirty, onClick: save }, "保存参数"),
                h("button", { type: "button", className: "forge-btn", disabled: busy || customizedCount === 0, onClick: reset }, "恢复默认值"),
                h("span", { className: "forge-status", role: "status" }, message),
              )
            : null,
          h("div", { className: "forge-foot" }, "参数写入 context-forge.json 的 algorithmSettings." + kind + "." + algo.id + "；默认值来自算法描述符的 settings schema（算法 v" + (algo.version || 1) + "）。"),
        ),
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

    function TextRow(props) {
      const { label, value, placeholder, onChange } = props;
      return h(
        "label",
        { className: "forge-policy-row" },
        h("span", null, label),
        h("input", {
          type: "text",
          className: "forge-input",
          value: typeof value === "string" ? value : "",
          placeholder: placeholder || "",
          onChange: function (e) { onChange(e.target.value); },
        }),
      );
    }

    /** 设置弹窗里的「压缩与记忆」：只放全局设置（运行策略 / 模型配置 / 生命周期诊断）。 */
    function SettingsSection() {
      const [state, setState] = React.useState(null);
      const [policy, setPolicy] = React.useState(null);
      const [model, setModel] = React.useState(null);
      const [modelStatus, setModelStatus] = React.useState("");
      const [modelBusy, setModelBusy] = React.useState(false);
      const [status, setStatus] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      const [lifecycle, setLifecycle] = React.useState(null);
      const [lifecycleBusy, setLifecycleBusy] = React.useState(false);
      const [lifecycleMsg, setLifecycleMsg] = React.useState("");

      const takePolicy = function (st) {
        if (!st || !st.ok) return;
        setPolicy({
          autoPolicy: Object.assign({}, st.autoPolicy),
          memoryAuto: Object.assign({}, st.memoryAuto),
          recall: Object.assign({}, st.recall),
        });
      };

      const cloneModel = function (m) {
        const source = m && typeof m === "object" ? m : {};
        return {
          compression: Object.assign({}, source.compression),
          memory: Object.assign({}, source.memory),
        };
      };

      const updateModelRole = function (role, patch) {
        setModel(function (prev) {
          const base = prev || cloneModel(null);
          return Object.assign({}, base, { [role]: Object.assign({}, base[role], patch) });
        });
        setModelStatus("");
      };

      React.useEffect(function () {
        let alive = true;
        callApi({ action: "state" }).then(function (st) {
          if (!alive) return;
          if (st && st.ok) {
            setState(st);
            takePolicy(st);
            if (st.model) setModel(cloneModel(st.model));
          } else {
            setStatus("加载失败：" + errorText(st, "未知错误"));
          }
        });
        return function () { alive = false; };
      }, []);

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

      const saveModel = async function () {
        if (!model) return;
        setModelBusy(true);
        setModelStatus("保存模型配置中…");
        const reply = await callApi({ action: "saveModel", model: model });
        setModelBusy(false);
        if (reply && reply.ok) {
          if (reply.model) setModel(cloneModel(reply.model));
          if (reply.modelInfo) setState(function (prev) { return prev ? Object.assign({}, prev, { modelInfo: reply.modelInfo }) : prev; });
          setModelStatus("模型配置已保存。");
        } else {
          setModelStatus("保存模型配置失败：" + errorText(reply, "未知错误"));
        }
      };

      const loadLifecycle = async function () {
        setLifecycleBusy(true);
        setLifecycleMsg("检查中…");
        const reply = await callApi({ action: "lifecycle" });
        setLifecycleBusy(false);
        if (reply && reply.ok) {
          setLifecycle(reply);
          setLifecycleMsg("");
        } else {
          setLifecycleMsg("检查失败：" + errorText(reply, "未知错误"));
        }
      };

      const runInitLifecycle = async function () {
        setLifecycleBusy(true);
        setLifecycleMsg("初始化中…");
        const reply = await callApi({ action: "lifecycleInit" });
        setLifecycleBusy(false);
        if (reply && reply.ok) {
          setLifecycle(reply.report || null);
          const changed = reply.changed || {};
          const created = (Array.isArray(changed.stateDirsCreated) ? changed.stateDirsCreated.length : 0) + (changed.storeRootCreated ? 1 : 0) + (changed.manifestCreated ? 1 : 0);
          setLifecycleMsg(created > 0 ? "初始化完成：新建 " + created + " 项" : "初始化完成：环境已是就绪状态");
        } else {
          setLifecycleMsg("初始化失败：" + errorText(reply, "未知错误"));
        }
      };

      const percentOf = function (ratio) {
        const n = Number(ratio);
        return Number.isFinite(n) ? Math.round(n * 100) : 35;
      };

      if (!state || !policy) {
        return h(
          "div",
          { className: "forge-root", "data-forge-settings": "true" },
          h("style", null, CSS),
          h("p", { className: "forge-lead" }, "全局设置加载中… " + status),
        );
      }

      const modelDefault = state.modelInfo && state.modelInfo.default ? state.modelInfo.default : null;
      const policySection = h(
        "section",
        { className: "forge-section forge-policy", key: "forge-policy", "data-forge-policy": "true" },
        h("h4", { className: "forge-section-title" }, "运行策略", h("span", { className: "forge-section-sub" }, "什么时候自动工作；只放设置，不放状态")),
        h(
          "div",
          { className: "forge-policy-group" },
          h("div", { className: "forge-policy-title" }, "压缩"),
          h(ToggleRow, { label: "自动压缩", checked: policy.autoPolicy.enabled, onChange: function (v) { setPart("autoPolicy", { enabled: v }); } }),
          h(NumberRow, { label: "压力阀（%）", value: percentOf(policy.autoPolicy.defaultPressureThreshold), min: 1, max: 99, onChange: function (v) { setPart("autoPolicy", { defaultPressureThreshold: Math.min(99, Math.max(1, v)) / 100 }); } }),
          h(NumberRow, { label: "保留最近轮数", value: policy.autoPolicy.keepRecentTurns, min: 0, onChange: function (v) { setPart("autoPolicy", { keepRecentTurns: Math.max(0, Math.round(v)) }); } }),
          h(NumberRow, { label: "两次压缩最小间隔（步）", value: policy.autoPolicy.minStepsBetween, min: 0, onChange: function (v) { setPart("autoPolicy", { minStepsBetween: Math.max(0, Math.round(v)) }); } }),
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
          h(ToggleRow, { label: "同一会话里同一 claim 只注入一次", checked: policy.recall.perClaimOnce, onChange: function (v) { setPart("recall", { perClaimOnce: v }); } }),
          h(ToggleRow, { label: "始终注入核心记忆（pinned claim）", checked: policy.recall.pinnedEnabled, onChange: function (v) { setPart("recall", { pinnedEnabled: v }); } }),
          h(NumberRow, { label: "核心记忆预算（tokens）", value: policy.recall.pinnedBudgetTokens, min: 1, onChange: function (v) { setPart("recall", { pinnedBudgetTokens: Math.max(1, Math.round(v)) }); } }),
          h(NumberRow, { label: "核心记忆最多条数", value: policy.recall.pinnedLimit, min: 1, onChange: function (v) { setPart("recall", { pinnedLimit: Math.max(1, Math.round(v)) }); } }),
        ),
        h(
          "div",
          { className: "forge-policy-group" },
          h("div", { className: "forge-policy-title" }, "记忆写入（提取）"),
          h(ToggleRow, { label: "自动写入记忆", checked: policy.memoryAuto.enabled, onChange: function (v) { setPart("memoryAuto", { enabled: v }); } }),
          h(NumberRow, { label: "每 N 轮触发", value: policy.memoryAuto.afterTurns, min: 0, onChange: function (v) { setPart("memoryAuto", { afterTurns: Math.max(0, Math.round(v)) }); } }),
          h(NumberRow, { label: "每 N 步触发", value: policy.memoryAuto.afterSteps, min: 0, onChange: function (v) { setPart("memoryAuto", { afterSteps: Math.max(0, Math.round(v)) }); } }),
          h(NumberRow, { label: "每 N 次压缩触发", value: policy.memoryAuto.afterCompressions, min: 0, onChange: function (v) { setPart("memoryAuto", { afterCompressions: Math.max(0, Math.round(v)) }); } }),
          h(NumberRow, { label: "空闲 N 分钟触发（0=关）", value: policy.memoryAuto.afterMinutes, min: 0, onChange: function (v) { setPart("memoryAuto", { afterMinutes: Math.max(0, Math.round(v)) }); } }),
          h(ToggleRow, { label: "会话结束时补提取一次", checked: policy.memoryAuto.onSessionEnd, onChange: function (v) { setPart("memoryAuto", { onSessionEnd: v }); } }),
          h(ToggleRow, { label: "允许 agent 主动调用提取工具", checked: policy.memoryAuto.onAgentCall, onChange: function (v) { setPart("memoryAuto", { onAgentCall: v }); } }),
        ),
        h(
          "div",
          { className: "forge-actions" },
          h("button", { type: "button", className: "forge-btn forge-btn-primary", disabled: busy, onClick: savePolicy }, "保存策略"),
          h("span", { className: "forge-status", role: "status" }, status),
        ),
      );

      const modelGroup = function (role, title, hint) {
        const cfg = model[role] || {};
        return h(
          "div",
          { className: "forge-policy-group", key: "model-" + role, "data-forge-model-role": role },
          h("div", { className: "forge-policy-title" }, title),
          h(
            "label",
            { className: "forge-policy-row" },
            h("span", null, "使用模型"),
            h(
              "select",
              {
                className: "forge-select",
                "data-forge-model-mode": role,
                value: cfg.mode,
                onChange: function (e) { updateModelRole(role, { mode: e.target.value }); },
              },
              h("option", { value: "follow" }, "跟随当前 Agent 默认模型"),
              h("option", { value: "fixed" }, "固定 provider / model"),
            ),
          ),
          cfg.mode === "fixed"
            ? [
                h(TextRow, { key: role + "-provider", label: "provider", value: cfg.provider, placeholder: "例如 deepseek", onChange: function (v) { updateModelRole(role, { provider: v }); } }),
                h(TextRow, { key: role + "-model", label: "model", value: cfg.model, placeholder: "例如 deepseek-chat", onChange: function (v) { updateModelRole(role, { model: v }); } }),
              ]
            : h("div", { className: "forge-policy-hint" }, modelDefault ? "当前默认模型：" + modelDefault.provider + " / " + modelDefault.model : "没有读到当前 Agent 默认模型；如果保存后仍读不到，请改用固定模式。"),
          h(NumberRow, { label: "最大输出 tokens", value: cfg.maxTokens, min: 1, onChange: function (v) { updateModelRole(role, { maxTokens: Math.max(1, Math.round(v)) }); } }),
          h(NumberRow, { label: "temperature", value: cfg.temperature, min: 0, max: 2, step: 0.1, onChange: function (v) { updateModelRole(role, { temperature: Math.min(2, Math.max(0, v)) }); } }),
          h("div", { className: "forge-policy-hint" }, hint),
        );
      };

      const modelSection = model
        ? h(
            "section",
            { className: "forge-section forge-policy", key: "forge-model", "data-forge-model": "true" },
            h("h4", { className: "forge-section-title" }, "模型配置", h("span", { className: "forge-section-sub" }, "压缩与记忆分开选；复用 DSH 模型，只选模型不存 API key")),
            modelGroup("compression", "压缩模型", "生成式压缩算法调用模型时使用；不会影响记忆提取。"),
            modelGroup("memory", "记忆模型", "记忆提取 / 记忆侧 provider 调用模型时使用；不会影响压缩。"),
            h("div", { className: "forge-policy-hint" }, "模型由 DSH 的 llm 服务调用，鉴权沿用宿主配置；这里只保存 provider / model / 输出参数。Embedding 与 rerank 目前没有宿主适配器，仍由算法/宿主自行提供。"),
            h(
              "div",
              { className: "forge-actions" },
              h("button", { type: "button", className: "forge-btn forge-btn-primary", disabled: modelBusy, onClick: saveModel }, "保存模型配置"),
              h("span", { className: "forge-status", role: "status" }, modelStatus),
            ),
          )
        : null;

      const lifecycleSection = h(
        "section",
        { className: "forge-section forge-policy", key: "forge-lifecycle", "data-forge-lifecycle": "true" },
        h("h4", { className: "forge-section-title" }, "生命周期诊断", h("span", { className: "forge-section-sub" }, "只读检查；初始化不写 claim、不改配置")),
        h(
          "div",
          { className: "forge-actions" },
          h("button", { type: "button", className: "forge-btn-sm", disabled: lifecycleBusy, onClick: loadLifecycle, "data-forge-lifecycle-check": "true" }, "检查环境"),
          h("button", { type: "button", className: "forge-btn-sm", disabled: lifecycleBusy, onClick: runInitLifecycle, "data-forge-lifecycle-init": "true" }, "初始化环境"),
          h("span", { className: "forge-status", role: "status" }, lifecycleMsg),
        ),
        lifecycle
          ? h("div", { className: "forge-hint", "data-forge-lifecycle-report": "true" }, lifecycleSummaryText(lifecycle))
          : h("div", { className: "forge-hint" }, "点「检查环境」读取配置 / 主机前提 / 记忆库状态；不会在打开页面时自动 verify 全库。"),
      );

      return h(
        "div",
        { className: "forge-root", "data-forge-settings": "true" },
        h("style", null, CSS),
        h(
          "div",
          { className: "forge-panel" },
          h("div", { className: "forge-main-head" }, h("h2", { className: "forge-main-title" }, "压缩与记忆"), h("div", { className: "forge-main-sub" }, "全局设置 · 算法选择在左侧「压缩与记忆」")),
          policySection,
          modelSection,
          lifecycleSection,
        ),
      );
    }

    /** 左侧「压缩与记忆」主面板：只放算法选择 + 算法详情，不放策略 / 模型配置。 */
    function Panel() {
      const [state, setState] = React.useState(null);
      const [picked, setPicked] = React.useState(null);
      const [status, setStatus] = React.useState("");
      const [busy, setBusy] = React.useState(false);
      // { kind, id } = 正在查看哪个算法的参数页（null = 配置总览）
      const [detail, setDetail] = React.useState(null);

      const applyState = function (st) {
        if (!st || !st.ok) return;
        setState(st);
        setPicked(st.selection);
      };

      React.useEffect(function () {
        let alive = true;
        callApi({ action: "state" }).then(function (st) {
          if (!alive) return;
          if (st && st.ok) {
            setState(st);
            setPicked(st.selection);
          } else {
            setStatus("加载失败：" + errorText(st, "未知错误"));
          }
        });
        return function () {
          alive = false;
        };
      }, []);

      if (!state) {
        return h(
          "div",
          { className: "forge-root forge-main" },
          h("style", null, CSS),
          h("div", { className: "forge-main-inner" }, h("p", { className: "forge-lead" }, "压缩与记忆加载中… " + status)),
        );
      }

      const catalog = state.catalog;

      // 点卡片 → 进该算法的详情/参数页；返回配置时回到总览。
      const openDetail = function (kind, id) {
        setDetail({ kind: kind, id: id });
        setStatus("");
      };

      // 这个算法有几项被改过（有效值 ≠ schema default）；0 = 还没自定义过。
      const customizedCountOf = function (kind, algo) {
        const schema = algo && Array.isArray(algo.settings) ? algo.settings : [];
        const values = state.algorithmSettings && state.algorithmSettings[kind] ? state.algorithmSettings[kind][algo.id] : null;
        if (!values) return 0;
        return schema.filter(function (f) { return values[f.key] !== f.default; }).length;
      };

      const onPick = function (kind, id) {
        const next = {};
        next.compression = picked.compression;
        next.memory = picked.memory;
        if (picked.extraction) next.extraction = picked.extraction;
        next[kind] = id;
        setPicked(next);
        setStatus("");
      };

      const switchReplacement = function (kind, replacement) {
        if (!replacement) return;
        const next = {};
        next.compression = picked.compression;
        next.memory = picked.memory;
        if (picked.extraction) next.extraction = picked.extraction;
        next[kind] = replacement;
        setPicked(next);
        setStatus("已选择替代算法 " + replacement + "，点击「保存」生效。");
      };

      const save = async function () {
        setBusy(true);
        setStatus("保存中…");
        const reply = await callApi({ action: "save", selection: picked });
        setBusy(false);
        if (reply && reply.ok) {
          applyState(reply);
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
          applyState(reply);
          setStatus("已恢复默认算法选择（只重置选择；各算法的参数与运行策略保留）。");
        } else {
          setStatus("恢复默认失败：" + errorText(reply, "未知错误"));
        }
      };

      const sectionHint = { compression: "先选", memory: "怎么找回", extraction: "可选" };

      if (detail) {
        const detailSection = (catalog.sections || []).filter(function (s) { return s.kind === detail.kind; })[0];
        const detailAlgo = detailSection ? detailSection.algorithms.filter(function (a) { return a.id === detail.id; })[0] : null;
        if (detailAlgo) {
          const detailValues = (state.algorithmSettings && state.algorithmSettings[detail.kind] && state.algorithmSettings[detail.kind][detail.id]) || {};
          return h(
            "div",
            { className: "forge-root forge-main", "data-forge-main": "true" },
            h("style", null, CSS),
            h(
              "div",
              { className: "forge-main-inner" },
              h(AlgorithmDetail, {
                key: detail.kind + ":" + detail.id,
                kind: detail.kind,
                algo: detailAlgo,
                values: detailValues,
                onBack: function () { setDetail(null); },
                onState: applyState,
              }),
            ),
          );
        }
      }

      const selectionWarnings = Array.isArray(catalog.warnings)
        ? catalog.warnings.filter(function (w) {
            return w && (w.code === "selection/deprecated" || w.code === "selection/retired" || w.code === "selection/migrated");
          })
        : [];

      return h(
        "div",
        { className: "forge-root forge-main", "data-forge-main": "true" },
        h("style", null, CSS),
        h(
          "div",
          { className: "forge-main-inner" },
          h(
            "div",
            { className: "forge-main-head" },
            h("h2", { className: "forge-main-title" }, "压缩与记忆"),
            h("div", { className: "forge-main-sub" }, "算法选择 · 全局生效 · 点卡片查看完整介绍与参数"),
          ),
          h(
            "div",
            { className: "forge-panel" },
            selectionWarnings.length > 0
              ? h(
                  "div",
                  { className: "forge-migration", "data-forge-migration-banner": "true" },
                  selectionWarnings.map(function (w, index) {
                    return h(
                      "div",
                      { key: (w.code || "warn") + ":" + (w.kind || "") + ":" + index, className: "forge-migration-warn" },
                      w.message,
                      w.replacedBy
                        ? h("button", {
                            type: "button",
                            className: "forge-btn-sm",
                            "data-forge-migrate-to": w.replacedBy,
                            onClick: function () { switchReplacement(w.kind, w.replacedBy); },
                          }, "切换到 " + w.replacedBy)
                        : null,
                    );
                  }),
                )
              : null,
            (function () {
              const byKind = {};
              (catalog.sections || []).forEach(function (s) { byKind[s.kind] = s; });
              const renderSection = function (section, titleOverride) {
                if (!section) return null;
                const selectedId = picked ? picked[section.kind] : null;
                const cardsFor = function (list) {
                  return list.map(function (algo) {
                    return h(AlgorithmCard, {
                      key: algo.id,
                      kind: section.kind,
                      algo: algo,
                      checked: Boolean(selectedId === algo.id),
                      onPick: onPick,
                      onOpen: openDetail,
                      customizedCount: customizedCountOf(section.kind, algo),
                    });
                  });
                };
                const renderGroup = function (key, title, list, opts) {
                  const options = opts || {};
                  const cards = options.extraCards ? [...options.extraCards, ...cardsFor(list)] : cardsFor(list);
                  if (cards.length === 0) return null;
                  const body = h("div", { className: "forge-cards", "data-forge-cards": section.kind + ":" + key }, cards);
                  const head = title
                    ? h("div", { className: "forge-algo-group-title" }, title, h("span", { className: "forge-group-count" }, cards.length + " 个"))
                    : null;
                  if (options.details) {
                    return h(
                      "details",
                      { className: "forge-algo-group forge-group-deprecated", key: key, "data-forge-group": key, open: options.open || undefined },
                      h("summary", null, head),
                      body,
                    );
                  }
                  return h("div", { className: "forge-algo-group", key: key, "data-forge-group": key }, head, body);
                };

                const byStage = function (stage) {
                  return section.algorithms.filter(function (algo) { return lifecycleStage(algo) === stage; });
                };
                const recommended = byStage("recommended");
                const stable = byStage("stable");
                const experimental = byStage("experimental");
                const deprecated = byStage("deprecated");
                const retired = byStage("retired");
                const groups = [];

                // 推荐 + 稳定（+ 实验）合成一张可用列表：不按阶段分块，只保留卡片上的生命周期徽章。
                const available = [...recommended, ...stable, ...experimental];
                groups.push(renderGroup("available", "", available));
                if (deprecated.length > 0) {
                  const selectedDeprecated = deprecated.some(function (algo) { return algo.id === selectedId; });
                  groups.push(renderGroup("deprecated", "弃用（兼容）", deprecated, { details: true, open: selectedDeprecated }));
                }
                if (retired.length > 0) {
                  const selectedRetired = retired.some(function (algo) { return algo.id === selectedId; });
                  groups.push(renderGroup("retired", "已退役", retired, { details: true, open: selectedRetired }));
                }
                if (section.algorithms.length === 0) {
                  groups.push(h("div", { className: "forge-empty", "data-forge-empty": section.kind, key: "empty" }, section.kind === "extraction" ? "还没有注册提取器。" : "暂无算法。"));
                }
                return h(
                  "section",
                  { className: "forge-section", key: section.kind, "data-forge-section": section.kind },
                  h(
                    "h4",
                    { className: "forge-section-title" },
                    titleOverride || section.title,
                    h("span", { className: "forge-section-sub" }, sectionHint[section.kind] || ""),
                    section.kind === "extraction"
                      ? h(
                          "label",
                          { className: "forge-no-extraction", "data-forge-extraction-off": "true" },
                          h("input", {
                            type: "radio",
                            name: "forge-extraction",
                            value: "",
                            checked: !picked || !picked.extraction,
                            onChange: function () { onPick("extraction", null); },
                          }),
                          h("span", null, "不提取"),
                        )
                      : null,
                  ),
                  h("div", { className: "forge-algo-groups", "data-forge-cards": section.kind }, groups),
                );
              };
              return [
                renderSection(byKind.compression, "压缩算法"),
                h(
                  "div",
                  { className: "forge-group", key: "forge-memory-group" },
                  h("h3", { className: "forge-group-title" }, "记忆"),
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
            h("div", { className: "forge-foot" }, "默认 = 压缩 " + catalog.defaultSelection.compression + " / 记忆 " + catalog.defaultSelection.memory + " / 提取 " + (catalog.defaultSelection.extraction || "（不提取）") + " · 算法选择与参数写入 context-forge.json；运行策略 / 模型配置在设置 →「压缩与记忆」"),
          ),
        ),
      );
    }

    function ForgeSessionView(props) {
      const sessionId = props && typeof props.sessionId === "string" ? props.sessionId : "";
      const [status, setStatus] = React.useState(null);
      const [statusErr, setStatusErr] = React.useState("");
      const [mem, setMem] = React.useState(null);
      const [memErr, setMemErr] = React.useState("");
      const [query, setQuery] = React.useState("");
      const [stateFilter, setStateFilter] = React.useState("");
      const [notice, setNotice] = React.useState("");
      const [memBusy, setMemBusy] = React.useState(false);
      const [resetBusy, setResetBusy] = React.useState(false);

      const loadStatus = async function () {
        if (!sessionId) return;
        const reply = await callApi({ action: "sessionStatus", sessionId: sessionId });
        if (reply && reply.ok) {
          setStatus(reply);
          setStatusErr("");
        } else {
          setStatusErr(errorText(reply, "加载失败"));
        }
      };

      const loadMemory = async function (q, st) {
        if (!sessionId) return;
        const reply = await callApi({
          action: "memorySearch",
          sessionId: sessionId,
          query: typeof q === "string" ? q : query,
          state: typeof st === "string" ? st : stateFilter,
          limit: 30,
        });
        if (reply && reply.ok) {
          setMem(reply);
          setMemErr("");
        } else {
          setMem(null);
          setMemErr(errorText(reply, "加载失败"));
        }
      };

      React.useEffect(function () {
        if (!sessionId) return undefined;
        loadStatus();
        loadMemory("", "");
        const timer = setInterval(function () { loadStatus(); }, 4000);
        return function () { clearInterval(timer); };
      }, [sessionId]);

      const doSearch = async function () {
        setMemBusy(true);
        await loadMemory(query, stateFilter);
        setMemBusy(false);
      };

      const doMark = async function (id, next) {
        setMemBusy(true);
        setNotice("");
        const reply = await callApi({ action: "memoryMark", sessionId: sessionId, id: id, state: next });
        if (reply && reply.ok) {
          setNotice(next === "invalidated" ? "已停用这条记忆（不再召回）。" : "已恢复为可召回。");
          await loadMemory(query, stateFilter);
          loadStatus();
        } else {
          setNotice("操作失败：" + errorText(reply, "未知错误"));
        }
        setMemBusy(false);
      };

      const doResetSession = async function () {
        if (!sessionId || resetBusy) return;
        if (typeof window !== "undefined" && typeof window.confirm === "function") {
          const ok = window.confirm("重置本会话运行状态（自动压缩计数 / 召回去重 / 提取游标）？状态文件会先备份为 .bak-<ts>；claims、配置不会动。");
          if (!ok) return;
        }
        setResetBusy(true);
        setNotice("");
        const reply = await callApi({ action: "lifecycleResetSession", sessionId: sessionId });
        if (reply && reply.ok) {
          const moved = Array.isArray(reply.moved) ? reply.moved.length : 0;
          setNotice(moved > 0 ? "已重置本会话运行状态（备份并移走 " + moved + " 个状态文件）。" : "已重置本会话运行状态（没有状态文件需要备份）。");
          await loadStatus();
          await loadMemory(query, stateFilter);
        } else {
          setNotice("重置失败：" + errorText(reply, "未知错误"));
        }
        setResetBusy(false);
      };

      const kv = function (label, value) {
        return h(
          "div",
          { className: "forge-kv" },
          h("span", { className: "forge-kv-k" }, label),
          h("span", { className: "forge-kv-v" }, value === undefined || value === null || value === "" ? "—" : value),
        );
      };

      if (!sessionId) {
        return h(
          "div",
          { className: "forge-root forge-view", "data-forge-view": "true" },
          h("style", null, CSS),
          h("div", { className: "forge-empty-state" }, "没有拿到当前会话 id，无法显示本会话的压缩 / 记忆状态。"),
        );
      }

      const config = status && status.config ? status.config : null;
      const sel = config ? config.selection : {};
      const ap = config ? config.autoPolicy : null;
      const rp = config ? config.recall : null;
      const mp = config ? config.memoryAuto : null;
      const comp = status ? status.compression : null;
      const rec = status ? status.recall : null;
      const ext = status ? status.extraction : null;

      const reasonOf = function (r) { return r ? COMPRESS_REASON[r] || r : ""; };
      const skipOf = function (r) { return r ? RECALL_SKIP[r] || r : ""; };
      const sinceText = function (ex, mpolicy) {
        const s = (ex && ex.sinceLast) || {};
        return "turns " + (s.turns || 0) + "/" + (mpolicy ? mpolicy.afterTurns : "?") + " · steps " + (s.steps || 0) + "/" + (mpolicy ? mpolicy.afterSteps : "?") + " · compressions " + (s.compressions || 0) + "/" + (mpolicy ? mpolicy.afterCompressions : "?");
      };

      const compressCard = h(
        "section",
        { className: "forge-view-card", "data-forge-card": "compression" },
        h("h4", { className: "forge-view-card-title" }, "自动压缩", h("span", { className: "forge-view-meta" }, ap ? (ap.enabled ? "开" : "关") + " · 压力阀 " + Math.round(ap.defaultPressureThreshold * 100) + "% · 超时 " + ap.timeoutMs + "ms" : "")),
        kv("算法", sel.compression || "—"),
        kv("最近判定", comp && comp.lastDecision ? reasonOf(comp.lastDecision.reason) + (comp.lastDecision.at ? " · " + agoText(comp.lastDecision.at) : "") : "本会话还没有压缩判定记录"),
        comp && comp.lastDecision && comp.lastDecision.reason === "model-algorithm-not-allowed"
          ? h("div", { className: "forge-hint" }, "当前算法会调用模型，但全局设置未允许模型算法自动运行：可到 设置 →「压缩与记忆」→ 运行策略 打开，或让助手调用 context_compress_now 手动压缩。")
          : null,
        comp && comp.lastOutcome ? kv("上次执行", (comp.lastOutcome.benefit ? "有收益" : "无收益") + (comp.lastOutcome.reason ? " · " + reasonOf(comp.lastOutcome.reason) : "") + (Number.isFinite(comp.lastOutcome.droppedTokens) ? " · 净省 " + comp.lastOutcome.droppedTokens + " tokens" : "")) : null,
        comp && comp.lastManualOutcome ? kv("上次手动压缩", comp.lastManualOutcome.ok ? "成功" + (Number.isFinite(comp.lastManualOutcome.droppedTokens) ? " · 净省 " + comp.lastManualOutcome.droppedTokens + " tokens" : "") : reasonOf(comp.lastManualOutcome.reason)) : null,
        comp && comp.counters ? kv("本会话计数", "自动 " + (comp.counters.autoRuns || 0) + " 次 · 冷却 " + (comp.counters.stepsSinceLast || 0) + " 步 · 连续无收益 " + (comp.counters.consecutiveNoBenefit || 0)) : null,
        comp && comp.lastDecision && comp.lastDecision.error ? kv("错误", String(comp.lastDecision.error)) : null,
      );

      const recallCard = h(
        "section",
        { className: "forge-view-card", "data-forge-card": "recall" },
        h("h4", { className: "forge-view-card-title" }, "自动召回", h("span", { className: "forge-view-meta" }, rp ? (rp.enabled ? "开" : "关") + " · " + rp.budgetTokens + " tokens / " + rp.limit + " 条" : "")),
        kv("算法", sel.memory || "—"),
        kv("最近召回", rec && rec.last ? (rec.last.ok ? "命中 " + rec.last.hits + " 条 · " + (rec.last.tokensEstimate || 0) + " tokens · " + (rec.last.elapsedMs || 0) + "ms" : "跳过：" + (skipOf(rec.last.skipped) || rec.last.error || "未命中")) + (rec.last.at ? " · " + agoText(rec.last.at) : "") : "本会话还没有召回记录"),
        rec && rec.last && rec.last.ok && Array.isArray(rec.last.claimIds) && rec.last.claimIds.length ? kv("命中 claim", rec.last.claimIds.join(", ")) : null,
        rec && rec.last && rec.last.query ? kv("上次 query", rec.last.query) : null,
        kv("本会话已注入", String(rec ? rec.injected : 0) + " 条"),
        rec && rec.last && rec.last.skipped === "disabled" ? h("div", { className: "forge-hint" }, "自动召回在全局设置里是关闭的：到 设置 →「压缩与记忆」→ 运行策略 打开。") : null,
      );

      const extractionCard = h(
        "section",
        { className: "forge-view-card", "data-forge-card": "extraction" },
        h("h4", { className: "forge-view-card-title" }, "记忆写入（提取）", h("span", { className: "forge-view-meta" }, mp ? (mp.enabled ? "开" : "关") + " · 每 " + mp.afterTurns + " 轮 / " + mp.afterSteps + " 步 / " + mp.afterCompressions + " 次压缩" : "")),
        kv("提取器", sel.extraction || "（不提取）"),
        kv("最近判定", ext && ext.lastDecision ? (ext.lastDecision.reason === "not-due" ? "未到阈值（" + sinceText(ext, mp) + "）" : ext.lastDecision.reason === "due" ? "到点，执行提取" : ext.lastDecision.reason === "no-extraction-provider" ? "没有选提取器（或不提取）" : ext.lastDecision.reason) + (ext.lastDecision.at ? " · " + agoText(ext.lastDecision.at) : "") : "本会话还没有提取判定记录"),
        ext && ext.lastResult ? kv("上次结果", ext.lastResult.ok ? "ok · claims " + ext.lastResult.claims + " · accepted " + ext.lastResult.accepted + " · written " + ext.lastResult.written : "失败：" + (ext.lastResult.error || ("errors " + ext.lastResult.errors))) : null,
        ext && ext.sinceLast ? kv("距上次成功写入", sinceText(ext, mp)) : null,
      );

      const stateOption = function (v, label) { return h("option", { value: v, key: v || "all" }, label); };
      const isRecallable = function (s) { return s === undefined || s === null || s === "observed" || s === "candidate" || s === "semantic"; };

      const memRows = mem && mem.ok && Array.isArray(mem.claims)
        ? mem.claims.map(function (c) {
            const st = c.state || "observed";
            const canRecall = isRecallable(st);
            const rec = c.recordedBy && typeof c.recordedBy.algorithm === "string" && c.recordedBy.algorithm.trim() !== "" ? c.recordedBy : null;
            const recAlgo = rec ? rec.algorithm.trim() : "";
            return h(
              "div",
              { className: "forge-mem-row", key: c.id },
              h(
                "div",
                { className: "forge-mem-top" },
                h("span", { className: "forge-badge " + (canRecall ? "forge-badge-on" : "forge-badge-off") }, st),
                h("span", { className: "forge-badge" }, c.kind),
                h(
                  "span",
                  {
                    className: "forge-badge forge-badge-src",
                    "data-forge-recorded-by": recAlgo,
                    title: rec
                      ? "记录算法：" + recAlgo + (rec.version ? " v" + rec.version : "") + (rec.at ? " · " + agoText(rec.at) : "")
                      : "这条旧记忆没有记录提取算法",
                  },
                  recAlgo ? "记录算法：" + recAlgo : "记录算法：未标注",
                ),
                h("span", { className: "forge-id" }, c.id),
                h(
                  "span",
                  { className: "forge-mem-actions" },
                  canRecall
                    ? h("button", { type: "button", className: "forge-btn-sm", disabled: memBusy, title: "标为 invalidated，不再被召回", onClick: function () { doMark(c.id, "invalidated"); } }, "停用")
                    : h("button", { type: "button", className: "forge-btn-sm", disabled: memBusy, title: "改回 observed，恢复召回", onClick: function () { doMark(c.id, "observed"); } }, "恢复"),
                ),
              ),
              h("div", { className: "forge-mem-text" }, c.text || ""),
              h(
                "div",
                { className: "forge-mem-meta" },
                c.scopeKey ? h("span", null, c.scopeKey) : null,
                c.cite ? h("span", null, "出处 " + c.cite.episode + " seq " + c.cite.seq) : null,
                c.updatedAt ? h("span", null, "更新 " + agoText(c.updatedAt)) : null,
              ),
            );
          })
        : null;

      const memoryCard = h(
        "section",
        { className: "forge-view-card", "data-forge-card": "memory" },
        h("h4", { className: "forge-view-card-title" }, "工作区记忆", h("span", { className: "forge-view-meta" }, mem && mem.ok ? (mem.matched + " 条匹配" + (mem.returned < mem.matched ? " · 显示前 " + mem.returned + " 条" : "")) : "")),
        h("div", { className: "forge-view-meta" }, status && status.scopeKey ? "可见范围：本工作区 " + status.scopeKey + " + 全局 u:*（只列当前可见的）" : status ? "这个会话没有 cwd，无法确定工作区 scope" : ""),
        h(
          "div",
          { className: "forge-mem-form" },
          h("input", {
            className: "forge-input",
            type: "search",
            placeholder: "搜索记忆文本（空 = 最近 30 条）…",
            value: query,
            onChange: function (e) { setQuery(e.target.value); },
            onKeyDown: function (e) { if (e.key === "Enter") doSearch(); },
          }),
          h(
            "select",
            { className: "forge-select", value: stateFilter, onChange: function (e) { const v = e.target.value; setStateFilter(v); loadMemory(query, v); } },
            stateOption("", "全部状态"),
            stateOption("observed", "observed · 生效"),
            stateOption("invalidated", "invalidated · 停用"),
            stateOption("stale", "stale · 过时"),
            stateOption("disputed", "disputed · 争议"),
            stateOption("candidate", "candidate"),
            stateOption("semantic", "semantic"),
          ),
          h("button", { type: "button", className: "forge-btn-sm", disabled: memBusy, onClick: doSearch }, "搜索"),
        ),
        memErr ? h("div", { className: "forge-hint" }, memErr) : null,
        notice ? h("div", { className: "forge-hint" }, notice) : null,
        mem && mem.ok && mem.claims.length === 0
          ? h("div", { className: "forge-empty-state" }, query || stateFilter ? "没有匹配的记忆。" : "这个工作区还没有可见的记忆。说一句明确的约束（例如「提交前必须跑测试」）让自动写入记下来，或跑 `npm run extract:once --write`。")
          : null,
        memRows,
      );

      return h(
        "div",
        { className: "forge-root forge-view", "data-forge-view": "true" },
        h("style", null, CSS),
        h(
          "div",
          { className: "forge-view-head" },
          h(
            "div",
            null,
            h("h3", { className: "forge-view-title" }, "压缩与记忆"),
            h("div", { className: "forge-view-sub" }, "本会话 " + shortSid(sessionId) + (status && status.scopeKey ? " · 工作区 " + status.scopeKey : "")),
          ),
          h(
            "div",
            { className: "forge-view-actions" },
            h("button", { type: "button", className: "forge-btn-sm", disabled: resetBusy, onClick: doResetSession, "data-forge-reset-session": "true" }, resetBusy ? "重置中…" : "重置本会话状态"),
            h("button", { type: "button", className: "forge-btn-sm", onClick: function () { loadStatus(); loadMemory(query, stateFilter); } }, "刷新"),
          ),
        ),
        h("p", { className: "forge-lead" }, "这一页是本会话的运行记录 + 当前工作区可见的长期记忆（随会话/工作区变化）；算法选择在左侧导航「压缩与记忆」（点算法卡片调参数），运行策略 / 模型配置 / 生命周期诊断在 设置 →「压缩与记忆」。"),
        statusErr ? h("div", { className: "forge-hint" }, statusErr) : null,
        !status ? h("div", { className: "forge-empty-state" }, "加载本会话状态中…") : null,
        status ? h("div", { className: "forge-view-cards" }, compressCard, recallCard, extractionCard) : null,
        memoryCard,
      );
    }

    /** 左侧导航图标（sidebar.panellist）：三条滑杆 = 「算法选择」；尺寸由侧栏通过 props.size 给。 */
    function ForgeIcon(props) {
      const size = props && Number.isFinite(props.size) ? props.size : 18;
      return h(
        "svg",
        { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", focusable: "false" },
        h("path", { d: "M4 6h9" }),
        h("circle", { cx: 16, cy: 6, r: 2.2 }),
        h("path", { d: "M18.2 6H20" }),
        h("path", { d: "M4 12h3" }),
        h("circle", { cx: 10, cy: 12, r: 2.2 }),
        h("path", { d: "M12.2 12H20" }),
        h("path", { d: "M4 18h11" }),
        h("circle", { cx: 18, cy: 18, r: 2.2 }),
      );
    }

    return {
      inject: ["slots"],
      apply(ctx) {
        // 左侧入口只放算法选择（main，key 与 sidebar.panellist 的 id 一致）+ 算法详情页。
        ctx.slots.inject("main", function () {
          return ctx.slots.register(
            {
              name: "main",
              key: "context-forge",
            },
            Panel,
          );
        });
        ctx.slots.inject("sidebar.panellist", function () {
          return ctx.slots.register(
            {
              name: "sidebar.panellist",
              id: "context-forge",
              order: 60,
              label: function () {
                return "压缩与记忆";
              },
            },
            ForgeIcon,
          );
        });
        // 全局设置（运行策略 / 模型配置 / 生命周期诊断）放回设置弹窗。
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
            SettingsSection,
          );
        });
        ctx.slots.inject("conversation.view", function () {
          return ctx.slots.register(
            {
              name: "conversation.view",
              id: "context-forge",
              order: 50,
              label: function () {
                return "压缩与记忆";
              },
            },
            ForgeSessionView,
          );
        });
      },
    };
  },
});
