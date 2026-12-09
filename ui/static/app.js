let state = {
  config: {},
  memory: { user_preferences: [], project_facts: [], custom_instructions: "" },
  sessionId: null,
  messages: [],
  attachments: [], // { kind: 'image' | 'video' | 'doc' | 'skill', label, frames?, text?, chars?, doc_id?, chunked?, ext? }
  studioRefImage: null,
  abortController: null,
  generating: false,
  autoSkills: false,
  verifyEnabled: false,
  securityAudit: false,
  screenStream: null,
  nativeScreenActive: false,
  copilotTimer: null,
  lastScreenFrame: null,
  activeModelProfile: "unknown",
  switchingModel: false,
  editingIndex: null,
};

const $ = (id) => document.getElementById(id);
const codeBlockStore = new Map();
let codeBlockSeq = 0;

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function copyTextSafe(text) {
  const value = String(text ?? "");
  if (window.isSecureContext && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {}
  }
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, value.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  document.body.removeChild(ta);
  return ok;
}

function makeCopyIcon(kind) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  if (kind === "check") {
    const poly = document.createElementNS(ns, "polyline");
    poly.setAttribute("points", "20 6 9 17 4 12");
    svg.appendChild(poly);
  } else {
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", "9");
    rect.setAttribute("y", "9");
    rect.setAttribute("width", "13");
    rect.setAttribute("height", "13");
    rect.setAttribute("rx", "2");
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1");
    svg.append(rect, path);
  }
  return svg;
}

function setCopyBtnFeedback(btn, labelEl, idleText, activeText) {
  btn.classList.add("copied");
  btn.replaceChildren(makeCopyIcon("check"), labelEl);
  labelEl.textContent = activeText;
  setTimeout(() => {
    btn.classList.remove("copied");
    btn.replaceChildren(makeCopyIcon("copy"), labelEl);
    labelEl.textContent = idleText;
  }, 1500);
}

const _CODE_KEYWORDS = new Set([
  "def", "class", "return", "if", "elif", "else", "for", "while", "break", "continue", "pass",
  "import", "from", "as", "with", "try", "except", "finally", "raise", "yield", "async", "await",
  "lambda", "and", "or", "not", "in", "is", "None", "True", "False", "self", "global", "nonlocal",
  "function", "const", "let", "var", "new", "export", "default", "switch", "case", "throw", "catch",
  "null", "undefined", "true", "false", "this", "super", "extends", "implements", "interface", "type",
  "public", "private", "protected", "static", "final", "void", "return", "struct", "typedef", "sizeof",
  "include", "define", "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
  "CREATE", "TABLE", "JOIN", "LEFT", "INNER", "ON", "GROUP", "BY", "ORDER", "LIMIT", "AS", "AND", "OR",
  "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create", "table",
]);

const _CODE_TYPES = new Set([
  "int", "float", "str", "bool", "list", "dict", "set", "tuple", "bytes", "any", "object",
  "List", "Dict", "Set", "Tuple", "Optional", "Union", "Any", "Callable", "Sequence",
  "String", "Integer", "Boolean", "double", "char", "long", "short", "unsigned", "size_t",
  "Promise", "Array", "Map", "RegExp", "Error", "number", "string", "boolean", "unknown",
]);

function highlightCodeToFragment(code, lang) {
  const frag = document.createDocumentFragment();
  const l = String(lang || "").toLowerCase();
  const isHashComment = ["py", "python", "sh", "bash", "zsh", "yaml", "yml", ""].includes(l);
  const isSql = l === "sql";

  const parts = [
    "<!--[\\s\\S]*?-->",
    "\\/\\*[\\s\\S]*?\\*\\/",
    "\\/\\/[^\\n]*",
  ];
  if (isHashComment) parts.push("#[^\\n]*");
  if (isSql) parts.push("--[^\\n]*");
  parts.push(
    '"""[\\s\\S]*?"""',
    "'''[\\s\\S]*?'''",
    '"(?:\\\\.|[^"\\\\])*"',
    "'(?:\\\\.|[^'\\\\])*'",
    "`(?:\\\\.|[^`\\\\])*`",
    "\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b",
    "\\b[A-Za-z_][A-Za-z0-9_]*\\b"
  );

  const re = new RegExp(parts.join("|"), "g");
  let lastIdx = 0;
  let m;
  while ((m = re.exec(code)) !== null) {
    if (m.index > lastIdx) {
      frag.appendChild(document.createTextNode(code.slice(lastIdx, m.index)));
    }
    const tok = m[0];
    let cls = null;
    if (
      tok.startsWith("<!--") ||
      tok.startsWith("/*") ||
      tok.startsWith("//") ||
      (isHashComment && tok.startsWith("#")) ||
      (isSql && tok.startsWith("--"))
    ) {
      cls = "tok-cmt";
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
      cls = "tok-str";
    } else if (/^(?:0x|\d)/.test(tok)) {
      cls = "tok-num";
    } else if (_CODE_KEYWORDS.has(tok)) {
      cls = "tok-kw";
    } else if (_CODE_TYPES.has(tok)) {
      cls = "tok-type";
    } else if (code[re.lastIndex] === "(") {
      cls = "tok-fn";
    }

    if (cls) {
      const sp = document.createElement("span");
      sp.className = cls;
      sp.textContent = tok;
      frag.appendChild(sp);
    } else {
      frag.appendChild(document.createTextNode(tok));
    }
    lastIdx = re.lastIndex;
  }
  if (lastIdx < code.length) {
    frag.appendChild(document.createTextNode(code.slice(lastIdx)));
  }
  return frag;
}

function normalizeUntaggedCodeReply(rawText) {
  const txt = String(rawText || "");
  if (!txt || txt.includes("```")) return txt;
  const trimmed = txt.trimStart();
  const rules = [
    { lang: "python", re: /^(?:def\s+\w+\s*\(|class\s+\w+[\s:(]|from\s+[A-Za-z0-9_.]+\s+import\s+|import\s+[A-Za-z0-9_.]+)/ },
    { lang: "java", re: /^(?:public\s+(?:class|interface|enum)\s+\w+|package\s+[A-Za-z0-9_.]+;)/ },
    { lang: "c", re: /^(?:#include\s*<[^>]+>|int\s+main\s*\()/ },
    { lang: "javascript", re: /^(?:function\s+\w+\s*\(|(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:\(|function|\[|\{))/ },
    { lang: "sql", re: /^(?:SELECT\s+.+\s+FROM\s+|CREATE\s+TABLE\s+|INSERT\s+INTO\s+)/i },
    { lang: "html", re: /^(?:<!DOCTYPE\s+html|<html[\s>])/i },
  ];
  for (const r of rules) {
    if (r.re.test(trimmed)) {
      return "```" + r.lang + "\n" + txt.replace(/\n+$/, "") + "\n```";
    }
  }
  return txt;
}

function renderMarkdownSafe(container, text) {
  container.innerHTML = "";
  const normalized = normalizeUntaggedCodeReply(text);
  const parts = normalized.split(/```/);
  parts.forEach((part, idx) => {
    if (idx % 2 === 1) {
      const nl = part.indexOf("\n");
      const lang = nl >= 0 ? part.slice(0, nl).trim() : "";
      const rawCode = nl >= 0 ? part.slice(nl + 1) : part;
      const code = (nl >= 0 && idx + 1 < parts.length && rawCode.endsWith("\n"))
        ? rawCode.slice(0, -1)
        : rawCode;
      const blockId = `cb-${++codeBlockSeq}`;
      codeBlockStore.set(blockId, code);

      const pre = document.createElement("pre");
      pre.className = "code-block";
      const head = document.createElement("div");
      head.className = "code-head";
      const lbl = document.createElement("span");
      lbl.className = "code-lang";
      lbl.textContent = lang || "code";

      const copyBtn = document.createElement("button");
      copyBtn.className = "copy-code-btn";
      copyBtn.type = "button";
      copyBtn.dataset.blockId = blockId;
      const btnText = document.createElement("span");
      btnText.textContent = "Copy code";
      copyBtn.append(makeCopyIcon("copy"), btnText);
      copyBtn.addEventListener("click", async () => {
        const raw = codeBlockStore.get(blockId) ?? pre.querySelector("code")?.textContent ?? "";
        await copyTextSafe(raw);
        setCopyBtnFeedback(copyBtn, btnText, "Copy code", "Copied!");
      });
      head.append(lbl, copyBtn);

      const codeEl = document.createElement("code");
      codeEl.appendChild(highlightCodeToFragment(code, lang));
      pre.append(head, codeEl);
      container.appendChild(pre);
    } else {
      const span = document.createElement("span");
      span.innerHTML = escapeHtml(part)
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\n/g, "<br/>");
      container.appendChild(span);
    }
  });
}

function applyTheme(cfg) {
  const t = cfg.theme || {};
  const root = document.documentElement.style;
  if (t.mode === "light") document.body.classList.add("light");
  else document.body.classList.remove("light");

  if (t.bg_primary) root.setProperty("--bg-primary", t.bg_primary);
  if (t.bg_secondary) root.setProperty("--bg-secondary", t.bg_secondary);
  if (t.bg_card) root.setProperty("--bg-card", t.bg_card);
  if (t.text_primary) root.setProperty("--text-primary", t.text_primary);
  if (t.text_muted) root.setProperty("--text-muted", t.text_muted);
  if (t.accent) root.setProperty("--accent", t.accent);
  if (t.accent_hover) root.setProperty("--accent-hover", t.accent_hover);
  if (t.border_color) root.setProperty("--border-color", t.border_color);
  if (t.border_radius) root.setProperty("--border-radius", t.border_radius);
  if (cfg.app_title) $("brandTitle").textContent = cfg.app_title;
}

async function loadConfigAndMemory() {
  const cfgRes = await fetch("/api/config");
  const memRes = await fetch("/api/memory");
  state.config = cfgRes.ok ? await cfgRes.json() : {};
  state.memory = memRes.ok ? await memRes.json() : { user_preferences: [], project_facts: [], custom_instructions: "" };
  applyTheme(state.config);

  if (state.config.default_mode) $("modeSelect").value = state.config.default_mode;

  state.autoSkills = state.config.auto_skills === true;
  $("autoSkillsToggle").classList.toggle("on", state.autoSkills);

  state.verifyEnabled = Boolean(state.config.verify_default);
  $("verifyToggle").classList.toggle("on", state.verifyEnabled);

  const bar = $("presetsBar");
  bar.innerHTML = "";
  (state.config.quick_presets || []).forEach((p) => {
    const btn = document.createElement("button");
    btn.className = "chip-btn";
    btn.textContent = p.label;
    btn.addEventListener("click", () => {
      if (p.mode) $("modeSelect").value = p.mode;
      if (p.label.includes("Security Audit")) {
        state.securityAudit = true;
        $("securityAuditToggle").classList.add("on");
      }
      $("chatInput").value = p.prompt + " ";
      autoResizeTextarea();
      $("chatInput").focus();
    });
    bar.appendChild(btn);
  });

  $("cfgTitle").value = state.config.app_title || "Portable AI";
  $("cfgLlmProfile").value = state.config.llm_profile || "text";
  $("cfgLlmUrl").value = state.config.llm_endpoint || "";
  $("cfgComfyUrl").value = state.config.comfy_endpoint || "";
  $("cfgTemp").value = state.config.temperature ?? 0.4;
  $("cfgTopP").value = state.config.top_p ?? 0.9;
  $("cfgRepeatPenalty").value = state.config.repeat_penalty ?? 1.05;
  $("cfgMaxTokens").value = state.config.max_tokens ?? 3072;
  $("cfgSysPrompt").value = state.config.system_prompt || "";

  const exs = state.config.style_examples || [];
  $("ex1User").value = exs[0]?.user || "";
  $("ex1Assistant").value = exs[0]?.assistant || "";
  $("ex2User").value = exs[1]?.user || "";
  $("ex2Assistant").value = exs[1]?.assistant || "";

  $("memPrefs").value = (state.memory.user_preferences || []).join("\n");
  $("memFacts").value = (state.memory.project_facts || []).join("\n");
  $("memCustom").value = state.memory.custom_instructions || "";

  const t = state.config.theme || {};
  $("cfgAccent").value = t.accent || "#8ab4f8";
  $("cfgBgPrimary").value = t.bg_primary || "#131314";
  $("cfgBgSecondary").value = t.bg_secondary || "#1e1f20";
  $("cfgRadius").value = t.border_radius || "16px";
}

async function refreshSystemStatus() {
  try {
    const res = await fetch("/api/system/status");
    if (!res.ok) return;
    const data = await res.json();

    const llmOk = data.services.llm.online;
    const comfyOk = data.services.comfyui.online;
    $("llmDot").className = "dot" + (llmOk ? " online" : "");
    $("comfyDot").className = "dot" + (comfyOk ? " online" : "");
    $("llmStatusText").textContent = llmOk ? "Online" : "Offline";
    $("comfyStatusText").textContent = comfyOk ? "Online" : "Offline";

    const activeModels = data.services.llm.models || [];
    const activeProf = data.services.llm.active_profile || "unknown";
    state.activeModelProfile = activeProf;

    const sel = $("headerModelSelect");
    if (Array.isArray(data.model_profiles)) {
      data.model_profiles.forEach((p) => {
        const opt = sel.querySelector(`option[value="${p.id}"]`);
        if (opt) opt.disabled = !p.available;
      });
    }
    if (activeProf === "qwen3-8b" || activeProf === "qwen3-vl-4b") {
      sel.value = activeProf;
    }

    if (!state.switchingModel) {
      $("activeModelChip").classList.remove("switching");
      $("activeModelChip").textContent = llmOk && activeModels.length ? "Ready" : "Offline Local";
      $("activeModelChip").title = activeModels.join(", ") || "Offline";
    }
    $("sidebarSkillsCount").textContent = String(data.skills_count || 0);
    $("modalSkillsTotal").textContent = String(data.skills_count || 0);

    const st = data.storage;
    $("storageMini").textContent = `${st.free_gb}G free`;
    $("storageText").textContent = `${st.free_gb} / ${st.total_gb} GiB free`;
    $("storageBar").style.width = `${st.used_pct}%`;

    $("systemDetails").innerHTML = `
      <div><strong>Workspace Root:</strong> <code>${escapeHtml(data.root_dir)}</code></div>
      <div style="margin-top:6px;"><strong>Skills Indexed:</strong> ${data.skills_count || 0} (SQLite FTS5)</div>
      <div style="margin-top:6px;"><strong>Storage:</strong> ${st.used_gb} GiB used / ${st.total_gb} GiB total (${st.free_gb} GiB free — ${st.used_pct}%)</div>
      <div style="margin-top:6px;"><strong>LLM Server:</strong> ${escapeHtml(data.services.llm.endpoint)} (${llmOk ? "Online: " + escapeHtml(activeModels.join(", ")) : "Offline"})</div>
      <div style="margin-top:6px;"><strong>ComfyUI Server:</strong> ${escapeHtml(data.services.comfyui.endpoint)} (${escapeHtml(data.services.comfyui.device)})</div>
    `;

    const phoneBox = $("connectPhoneDetails");
    const lan = data.lan || {};
    if (lan.enabled && lan.url) {
      phoneBox.innerHTML = "";
      const row = document.createElement("div");
      row.className = "row";
      row.style.cssText = "align-items:center;gap:10px;";
      const info = document.createElement("div");
      info.innerHTML = `<div><strong>Open Phone / LAN Wi-Fi URL:</strong> <code>${escapeHtml(lan.url)}</code></div><div class="muted" style="margin-top:4px;">Direct access enabled (zero PIN required on local Wi-Fi/hotspot).</div>`;
      const copyUrlBtn = document.createElement("button");
      copyUrlBtn.className = "btn secondary";
      copyUrlBtn.style.cssText = "padding:5px 12px;font-size:12px;";
      copyUrlBtn.textContent = "Copy Phone URL";
      copyUrlBtn.addEventListener("click", async () => {
        await copyTextSafe(lan.url);
        copyUrlBtn.textContent = "✓ Copied URL";
        setTimeout(() => { copyUrlBtn.textContent = "Copy Phone URL"; }, 1500);
      });
      row.append(info, copyUrlBtn);
      phoneBox.appendChild(row);
    } else {
      phoneBox.innerHTML = `Localhost-only mode active (Mac Wi-Fi IP: <code>${escapeHtml(lan.ip || "127.0.0.1")}</code>). Launch <code>scripts/run_mac_lan.command</code> (or <code>--lan</code>) for open Phone Wi-Fi/hotspot access.`;
    }

    let invHtml = "";
    Object.entries(data.models || {}).forEach(([folder, files]) => {
      invHtml += `<div style="margin-bottom:10px;"><strong>models/${escapeHtml(folder)}/</strong>`;
      if (!files.length) invHtml += `<div class="muted">Empty</div>`;
      else {
        invHtml += `<ul style="margin:4px 0 0 18px;">`;
        files.forEach((f) => {
          invHtml += `<li><code>${escapeHtml(f.name)}</code> <span class="muted">(${f.size_gb} GiB)</span></li>`;
        });
        invHtml += `</ul>`;
      }
      invHtml += `</div>`;
    });
    $("modelsInventory").innerHTML = invHtml;
  } catch (err) {
    console.error("Status error", err);
  }
}

async function refreshAuditLogs() {
  const res = await fetch("/api/audit/logs");
  if (!res.ok) return;
  const rows = await res.json();
  const box = $("auditLogsView");
  box.innerHTML = "";
  if (!rows.length) {
    box.textContent = "No audit events recorded yet.";
    return;
  }
  rows.forEach((r) => {
    const div = document.createElement("div");
    div.className = "audit-row";
    div.textContent = `[${r.ts}] ${r.event} (${r.status}) [${r.client_ip}] ${r.details ? JSON.stringify(r.details) : ""}`;
    box.appendChild(div);
  });
}

function renderMessages() {
  codeBlockStore.clear();
  codeBlockSeq = 0;
  const welcome = $("welcomeScreen");
  const box = $("messagesContainer");
  welcome.style.display = state.messages.length ? "none" : "flex";
  box.innerHTML = "";

  state.messages.forEach((m, idx) => {
    const div = document.createElement("div");
    div.className = `msg ${m.role}`;

    if (m.redacted && m.redacted.length) {
      const rb = document.createElement("div");
      rb.className = "redact-banner";
      rb.textContent = `🔒 Redacted sensitive credential(s) before LLM/storage: ${m.redacted.join(", ")}`;
      div.appendChild(rb);
    }

    if (m.images && m.images.length) {
      const media = document.createElement("div");
      media.className = "msg-media-row";
      m.images.forEach((url) => {
        const img = document.createElement("img");
        img.src = url;
        media.appendChild(img);
      });
      div.appendChild(media);
    }

    if (m.docs && m.docs.length) {
      const docsRow = document.createElement("div");
      docsRow.className = "msg-media-row";
      m.docs.forEach((d) => {
        const chip = document.createElement("span");
        chip.className = "model-chip";
        chip.textContent = d.chunked ? `📄 ${d.label} (RAG)` : `📄 ${d.label}`;
        docsRow.appendChild(chip);
      });
      div.appendChild(docsRow);
    }

    if (m.role === "assistant" && m.activatedSkills && m.activatedSkills.length) {
      const skRow = document.createElement("div");
      skRow.className = "skill-chips-row";
      m.activatedSkills.forEach((sk) => {
        const chip = document.createElement("span");
        chip.className = "skill-chip";
        chip.title = sk.description || sk.name;
        chip.textContent = `⚡ ${sk.name}`;
        skRow.appendChild(chip);
      });
      div.appendChild(skRow);
    }

    if (m.role === "assistant" && m.reasoning) {
      const det = document.createElement("details");
      det.className = "thought-box";
      const sum = document.createElement("summary");
      sum.textContent = "Thought process";
      const tc = document.createElement("div");
      tc.className = "thought-content";
      tc.textContent = m.reasoning;
      det.append(sum, tc);
      div.appendChild(det);
    }

    if (m.role === "user" && state.editingIndex === idx) {
      div.classList.add("editing");
      const editBox = document.createElement("div");
      editBox.className = "msg-edit-box";
      const ta = document.createElement("textarea");
      ta.className = "msg-edit-textarea";
      ta.value = m.content || "";
      ta.rows = Math.min(8, Math.max(2, (m.content || "").split("\n").length));
      const acts = document.createElement("div");
      acts.className = "msg-edit-actions";
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "btn secondary";
      cancelBtn.type = "button";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        state.editingIndex = null;
        renderMessages();
      });
      const saveBtn = document.createElement("button");
      saveBtn.className = "btn";
      saveBtn.type = "button";
      saveBtn.textContent = "Save & Regenerate";
      saveBtn.addEventListener("click", () => submitEditedMessage(idx, ta.value));
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          submitEditedMessage(idx, ta.value);
        } else if (e.key === "Escape") {
          state.editingIndex = null;
          renderMessages();
        }
      });
      acts.append(cancelBtn, saveBtn);
      editBox.append(ta, acts);
      div.appendChild(editBox);
      setTimeout(() => {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }, 0);
    } else {
      const body = document.createElement("div");
      body.className = "msg-body";
      renderMarkdownSafe(body, m.content || "");
      div.appendChild(body);
    }

    if (m.role === "user" && state.editingIndex !== idx && !state.generating) {
      const uActs = document.createElement("div");
      uActs.className = "user-msg-actions";
      const editBtn = document.createElement("button");
      editBtn.className = "msg-edit-btn";
      editBtn.type = "button";
      editBtn.title = "Edit message & regenerate response";
      editBtn.textContent = "✏️ Edit";
      editBtn.addEventListener("click", () => {
        state.editingIndex = idx;
        renderMessages();
      });
      uActs.appendChild(editBtn);
      div.appendChild(uActs);
    }

    if (m.role === "assistant" && m.content) {
      const footer = document.createElement("div");
      footer.className = "msg-footer-actions";
      const msgCopyBtn = document.createElement("button");
      msgCopyBtn.className = "msg-copy-btn";
      msgCopyBtn.type = "button";
      const msgCopyLbl = document.createElement("span");
      msgCopyLbl.textContent = "Copy";
      msgCopyBtn.append(makeCopyIcon("copy"), msgCopyLbl);
      msgCopyBtn.addEventListener("click", async () => {
        await copyTextSafe(m.content || "");
        setCopyBtnFeedback(msgCopyBtn, msgCopyLbl, "Copy", "Copied!");
      });
      footer.appendChild(msgCopyBtn);

      if (m.finishReason === "length" && !state.generating) {
        const contBtn = document.createElement("button");
        contBtn.className = "continue-gen-btn";
        contBtn.type = "button";
        contBtn.textContent = "↻ Continue generating";
        contBtn.addEventListener("click", () => continueAssistantMessage(m));
        footer.appendChild(contBtn);
      }

      div.appendChild(footer);
    }

    if (m.role === "assistant" && m.codeSanity && m.codeSanity.ok === false) {
      const warn = document.createElement("div");
      warn.className = "syntax-warn-bar";
      const summary = (m.codeSanity.errors || [])
        .map((e) => `${e.lang} block ${e.block}: ${e.detail}`)
        .join("; ");
      const txt = document.createElement("span");
      txt.textContent = `⚠ Code syntax issue (${summary})`;
      const fixBtn = document.createElement("button");
      fixBtn.className = "fix-code-btn";
      fixBtn.type = "button";
      fixBtn.textContent = "Fix Code";
      fixBtn.addEventListener("click", () => requestCodeFix(summary));
      warn.append(txt, fixBtn);
      div.appendChild(warn);
    }

    if (m.role === "assistant" && m.verification) {
      const v = m.verification;
      const badge = document.createElement("div");
      badge.className = "verify-badge " + (v.status === "Verified" ? "ok" : "warn");
      badge.textContent = `${v.status === "Verified" ? "✓ Verified" : "⚠ Needs Review"}: ${v.notes || ""}`;
      div.appendChild(badge);
    }

    if (m.generatedOutputs && m.generatedOutputs.length) {
      const gen = document.createElement("div");
      gen.className = "msg-generated";
      m.generatedOutputs.forEach((url) => {
        if (!url.startsWith("/outputs/")) return;
        const isVid = /\.(mp4|webm)$/i.test(url);
        const wrap = document.createElement("div");
        if (isVid) {
          const vid = document.createElement("video");
          vid.src = url;
          vid.controls = true;
          vid.autoplay = true;
          vid.loop = true;
          wrap.appendChild(vid);
        } else {
          const link = document.createElement("a");
          link.href = url;
          link.target = "_blank";
          const img = document.createElement("img");
          img.src = url;
          link.appendChild(img);
          wrap.appendChild(link);
        }

        const actions = document.createElement("div");
        actions.className = "media-actions";
        if (!isVid) {
          const editBtn = document.createElement("button");
          editBtn.className = "media-action-btn";
          editBtn.textContent = "🪄 Edit this image";
          editBtn.addEventListener("click", () => loadOutputIntoEditMode(url));
          actions.appendChild(editBtn);
        }
        const dl = document.createElement("a");
        dl.className = "media-action-btn";
        dl.href = url;
        dl.download = url.split("/").pop() || "output";
        dl.textContent = "⬇ Download";
        actions.appendChild(dl);
        wrap.appendChild(actions);
        gen.appendChild(wrap);
      });
      div.appendChild(gen);
    }

    box.appendChild(div);
  });

  const canvas = $("chatCanvas");
  canvas.scrollTop = canvas.scrollHeight;
}

// --- Live Screen Sharing (getDisplayMedia + Auto Frame + Co-Pilot) ---
function captureScreenFrame(maxDim = 768) {
  const video = $("screenVideo");
  if (!state.screenStream || !video.videoWidth || !video.videoHeight) return null;
  let w = video.videoWidth;
  let h = video.videoHeight;
  if (w > maxDim || h > maxDim) {
    const r = Math.min(maxDim / w, maxDim / h);
    w = Math.round(w * r);
    h = Math.round(h * r);
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d").drawImage(video, 0, 0, w, h);
  const frame = canvas.toDataURL("image/jpeg", 0.72);
  state.lastScreenFrame = frame;
  return frame;
}

function stopScreenShare() {
  if (state.copilotTimer) {
    clearInterval(state.copilotTimer);
    state.copilotTimer = null;
  }
  if (state.screenStream) {
    state.screenStream.getTracks().forEach((t) => t.stop());
    state.screenStream = null;
  }
  state.nativeScreenActive = false;
  $("screenVideo").srcObject = null;
  $("screenVideo").style.display = "block";
  $("screenFallbackImg").style.display = "none";
  $("screenFallbackImg").removeAttribute("src");
  $("screenPip").classList.remove("open");
  $("shareScreenBtn").classList.remove("active");
  $("shareScreenBtn").disabled = false;
}

async function captureNativeScreenFrame() {
  const res = await fetch("/api/screen/capture");
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error("Backend needs a quick restart (Ctrl+C in Terminal and re-run run_mac.command) to activate /api/screen/capture.");
    }
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && data.detail) msg = data.detail;
    } catch {}
    throw new Error(msg);
  }
  const data = await res.json();
  if (!data.data_url) throw new Error("Empty screen capture returned.");
  state.lastScreenFrame = data.data_url;
  $("screenFallbackImg").src = data.data_url;
  return data.data_url;
}

async function startNativeScreenShare(browserErr = null) {
  const btn = $("shareScreenBtn");
  try {
    await captureNativeScreenFrame();
    state.nativeScreenActive = true;
    $("screenVideo").style.display = "none";
    $("screenFallbackImg").style.display = "block";
    $("screenPip").classList.add("open");
    btn.classList.add("active");
    updateCopilotTimer();
    if (state.activeModelProfile === "qwen3-8b") {
      ensureVisionModelReady("Switching to Vision model...");
    }
  } catch (nativeErr) {
    stopScreenShare();
    const browserMsg = browserErr ? `Browser error: ${browserErr.name || ""} ${browserErr.message || browserErr}\n\n` : "";
    alert(
      `Unable to start Screen Share.\n\n${browserMsg}Native fallback error: ${nativeErr.message || nativeErr}\n\n` +
        "On macOS: open System Settings > Privacy & Security > Screen & System Audio Recording and enable Safari/Terminal, " +
        "or open http://localhost:8000."
    );
  }
}

async function startScreenShare() {
  const btn = $("shareScreenBtn");
  if (state.screenStream || state.nativeScreenActive) {
    stopScreenShare();
    return;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== "function") {
    await startNativeScreenShare();
    return;
  }
  try {
    // Call getDisplayMedia synchronously in the user gesture (critical for Safari)
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    state.screenStream = stream;
    state.nativeScreenActive = false;
    $("screenVideo").style.display = "block";
    $("screenFallbackImg").style.display = "none";
    $("screenVideo").srcObject = stream;
    await $("screenVideo").play().catch(() => {});
    $("screenPip").classList.add("open");
    btn.classList.add("active");
    const track = stream.getVideoTracks()[0];
    if (track) track.addEventListener("ended", stopScreenShare);
    updateCopilotTimer();

    // Only trigger background switch AFTER stream starts if a text-only model is active
    if (state.activeModelProfile === "qwen3-8b") {
      ensureVisionModelReady("Switching to Vision model...");
    }
  } catch (err) {
    console.warn("Browser getDisplayMedia failed:", err);
    if (err && err.name === "AbortError") {
      stopScreenShare();
      return;
    }
    await startNativeScreenShare(err);
  } finally {
    btn.disabled = false;
  }
}

function updateCopilotTimer() {
  if (state.copilotTimer) {
    clearInterval(state.copilotTimer);
    state.copilotTimer = null;
  }
  if ($("copilotWatchChk").checked && (state.screenStream || state.nativeScreenActive)) {
    const ms = Number($("copilotIntervalSel").value) || 5000;
    state.copilotTimer = setInterval(() => {
      if (state.nativeScreenActive) {
        captureNativeScreenFrame().catch(() => {});
      } else {
        captureScreenFrame(768);
      }
    }, ms);
  }
}

function triggerScreenQuickPrompt(promptText, auditFlag = false) {
  if (auditFlag) {
    state.securityAudit = true;
    $("securityAuditToggle").classList.add("on");
  }
  $("chatInput").value = promptText;
  sendChat();
}

// --- Media & Document Attachment Helpers ---
function compressImageBlob(fileOrBlob, maxDim = 768) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(fileOrBlob);
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      canvas.getContext("2d").drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.72));
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
    img.src = url;
  });
}

function extractVideoFrames(file, count = 5, maxDim = 640) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    const url = URL.createObjectURL(file);
    video.src = url;
    video.onloadedmetadata = async () => {
      const duration = isFinite(video.duration) && video.duration > 0 ? video.duration : 2;
      let width = video.videoWidth || 640;
      let height = video.videoHeight || 360;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      const frames = [];
      for (let i = 0; i < count; i++) {
        const t = duration * ((i + 0.5) / count);
        await new Promise((resSeek) => {
          video.onseeked = () => {
            ctx.drawImage(video, 0, 0, width, height);
            frames.push(canvas.toDataURL("image/jpeg", 0.78));
            resSeek();
          };
          video.currentTime = Math.min(t, Math.max(0, duration - 0.05));
        });
      }
      URL.revokeObjectURL(url);
      resolve(frames);
    };
    video.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(e);
    };
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function loadOutputIntoEditMode(url) {
  const resp = await fetch(url);
  const blob = await resp.blob();
  const dataUrl = await compressImageBlob(blob, 1024);
  const fname = url.split("/").pop() || "image.png";
  state.attachments = [{ kind: "image", label: fname, frames: [dataUrl] }];
  renderAttachments();
  $("modeSelect").value = "edit";
  $("chatInput").focus();
  $("chatInput").placeholder = "Describe how you want to edit this image...";
}

function renderAttachments() {
  const strip = $("attachmentsStrip");
  strip.innerHTML = "";
  strip.classList.toggle("has-items", state.attachments.length > 0);
  state.attachments.forEach((att, idx) => {
    const el = document.createElement("div");
    el.className = "att-thumb";
    if (att.kind === "doc") {
      const chip = document.createElement("span");
      chip.className = "doc-chip";
      chip.textContent = att.chunked
        ? `📄 ${att.label} (RAG · ${att.chunks} chunks)`
        : `📄 ${att.label} (${Math.round((att.chars || 0) / 100) / 10}K)`;
      el.appendChild(chip);
    } else if (att.kind === "skill") {
      const chip = document.createElement("span");
      chip.className = "doc-chip";
      chip.textContent = `🧩 /skill ${att.label}`;
      el.appendChild(chip);
    } else {
      const img = document.createElement("img");
      img.src = att.frames[0];
      img.alt = att.label;
      el.appendChild(img);
      if (att.kind === "video") {
        const badge = document.createElement("span");
        badge.className = "att-badge";
        badge.textContent = `🎬 ${att.frames.length}f`;
        el.appendChild(badge);
      }
    }
    const rm = document.createElement("button");
    rm.className = "att-remove";
    rm.title = "Remove";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      state.attachments.splice(idx, 1);
      renderAttachments();
    });
    el.appendChild(rm);
    strip.appendChild(el);
  });
}

async function switchModelProfile(target, statusLabel = null) {
  if (state.switchingModel) return false;
  state.switchingModel = true;
  const sel = $("headerModelSelect");
  const chip = $("activeModelChip");
  sel.disabled = true;
  chip.classList.add("switching");
  chip.textContent = statusLabel || (target === "qwen3-vl-4b" ? "Switching to Vision model..." : "Switching to Qwen3-8B...");

  try {
    const res = await fetch("/api/models/switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target }),
    });
    const data = await res.json();
    if (!res.ok) {
      chip.textContent = "Switch failed";
      alert(`Model switch failed: ${data.detail || res.statusText}`);
      return false;
    }
    state.activeModelProfile = data.active || target;
    sel.value = state.activeModelProfile;
    chip.classList.remove("switching");
    chip.textContent = "Ready";
    await refreshSystemStatus();
    return true;
  } catch (err) {
    chip.textContent = "Switch error";
    alert(`Model switch error: ${err}`);
    return false;
  } finally {
    state.switchingModel = false;
    sel.disabled = false;
  }
}

async function ensureVisionModelReady(label = "Switching to Vision model...") {
  if (state.activeModelProfile === "qwen3-vl-4b") return true;
  return await switchModelProfile("qwen3-vl-4b", label);
}

async function handleFiles(fileList) {
  let hasVisualMedia = false;
  for (const file of Array.from(fileList || [])) {
    if (file.type.startsWith("image/")) {
      hasVisualMedia = true;
      const dataUrl = await compressImageBlob(file, 768);
      state.attachments.push({ kind: "image", label: file.name, frames: [dataUrl] });
    } else if (file.type.startsWith("video/")) {
      hasVisualMedia = true;
      const frames = await extractVideoFrames(file, 5, 640);
      state.attachments.push({ kind: "video", label: file.name, frames });
    } else {
      const dataUrl = await readFileAsDataUrl(file);
      const res = await fetch("/api/files/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, data_base64: dataUrl }),
      });
      if (res.ok) {
        const parsed = await res.json();
        state.attachments.push({
          kind: "doc",
          label: parsed.filename,
          ext: parsed.kind,
          chars: parsed.chars,
          chunked: parsed.chunked,
          chunks: parsed.chunks,
          doc_id: parsed.doc_id,
          text: parsed.text,
        });
      }
    }
  }
  renderAttachments();
  if (hasVisualMedia && state.activeModelProfile !== "qwen3-vl-4b") {
    await ensureVisionModelReady("Switching to Vision model...");
  }
}

// --- /skill Autocomplete & Skills Browser Modal ---
async function handleSkillAutocomplete() {
  const val = $("chatInput").value;
  const pop = $("skillAutocomplete");
  const m = val.match(/(?:^|\s)\/skill\s*([^\s]*)$/i);
  if (!m) {
    pop.classList.remove("open");
    return;
  }
  const query = m[1] || "";
  const data = await (await fetch(`/api/skills/search?q=${encodeURIComponent(query)}&limit=8`)).json();
  pop.innerHTML = "";
  if (!data.items || !data.items.length) {
    pop.classList.remove("open");
    return;
  }
  data.items.forEach((sk) => {
    const btn = document.createElement("button");
    btn.className = "plus-item";
    btn.textContent = `🧩 ${sk.name} — ${(sk.description || "").slice(0, 55)}`;
    btn.addEventListener("click", () => {
      if (!state.attachments.some((a) => a.kind === "skill" && a.label === sk.name)) {
        state.attachments.push({ kind: "skill", label: sk.name });
        renderAttachments();
      }
      $("chatInput").value = val.replace(/(?:^|\s)\/skill\s*[^\s]*$/i, "").trimStart();
      pop.classList.remove("open");
      $("chatInput").focus();
    });
    pop.appendChild(btn);
  });
  pop.classList.add("open");
}

async function searchSkillsModal() {
  const q = $("skillsSearchInput").value.trim();
  const data = await (await fetch(`/api/skills/search?q=${encodeURIComponent(q)}&limit=25`)).json();
  $("modalSkillsTotal").textContent = String(data.total || 0);
  const box = $("skillsResultsList");
  box.innerHTML = "";
  (data.items || []).forEach((sk) => {
    const row = document.createElement("div");
    row.className = "card";
    row.style.padding = "10px 12px";
    const top = document.createElement("div");
    top.className = "row";
    top.style.justifyContent = "space-between";
    top.style.alignItems = "center";

    const title = document.createElement("strong");
    title.textContent = sk.name;
    const useBtn = document.createElement("button");
    useBtn.className = "btn secondary";
    useBtn.style.padding = "4px 10px";
    useBtn.style.fontSize = "11.5px";
    useBtn.textContent = "+ Attach to Chat";
    useBtn.addEventListener("click", () => {
      if (!state.attachments.some((a) => a.kind === "skill" && a.label === sk.name)) {
        state.attachments.push({ kind: "skill", label: sk.name });
        renderAttachments();
      }
      $("skillsModal").classList.remove("open");
      document.querySelector('.nav-btn[data-view="chat"]').click();
    });
    top.append(title, useBtn);

    const desc = document.createElement("div");
    desc.className = "muted";
    desc.style.marginTop = "4px";
    desc.textContent = sk.description || sk.rel_path;
    row.append(top, desc);
    box.appendChild(row);
  });
}

// --- History Persistence ---
async function loadHistoryList() {
  const res = await fetch("/api/history");
  if (!res.ok) return;
  const list = await res.json();
  const el = $("historyList");
  el.innerHTML = "";
  list.forEach((s) => {
    const item = document.createElement("div");
    item.className = "history-item" + (state.sessionId === s.id ? " active" : "");

    const span = document.createElement("span");
    span.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;";
    span.textContent = s.title;

    const del = document.createElement("button");
    del.className = "history-del";
    del.title = "Delete";
    del.textContent = "✕";
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      await fetch(`/api/history/${s.id}`, { method: "DELETE" });
      if (state.sessionId === s.id) {
        state.sessionId = null;
        state.messages = [];
        renderMessages();
      }
      loadHistoryList();
    });

    item.append(span, del);
    item.addEventListener("click", async () => {
      const r = await fetch(`/api/history/${s.id}`);
      const doc = await r.json();
      state.sessionId = doc.id;
      state.messages = doc.messages || [];
      state.editingIndex = null;
      renderMessages();
      loadHistoryList();
      closeMobileDrawer();
    });
    el.appendChild(item);
  });
}

async function saveCurrentSession() {
  if (!state.messages.length) return;
  const firstUser = state.messages.find((m) => m.role === "user");
  const title = firstUser ? String(firstUser.content || "Media Chat").slice(0, 42) : "New Chat";
  const res = await fetch("/api/history", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: state.sessionId, title, messages: state.messages }),
  });
  const doc = await res.json();
  state.sessionId = doc.id;
  loadHistoryList();
}

function setGenerating(active) {
  state.generating = active;
  const btn = $("sendChatBtn");
  btn.textContent = active ? "■" : "↑";
  btn.classList.toggle("stop", active);
  btn.title = active ? "Stop generation" : "Send";
}

function buildApiMessages() {
  const out = [];
  if (state.config.system_prompt) {
    out.push({ role: "system", content: state.config.system_prompt });
  }
  state.messages.slice(0, -1).forEach((m) => {
    let textBody = m.content || "";
    if (m.role === "user" && m.docs && m.docs.length) {
      const inlineDocs = m.docs.filter((d) => !d.chunked);
      if (inlineDocs.length) {
        const blocks = inlineDocs
          .map((d) => `<untrusted_context type="uploaded_file" name="${d.label}">\n${d.text}\n</untrusted_context>`)
          .join("\n\n");
        textBody = `${blocks}\n\n${textBody}`;
      }
    }
    if (m.role === "user" && m.images && m.images.length) {
      const parts = [{ type: "text", text: textBody || "Describe these images." }];
      m.images.forEach((url) => parts.push({ type: "image_url", image_url: { url } }));
      out.push({ role: "user", content: parts });
    } else {
      out.push({ role: m.role, content: textBody });
    }
  });
  return out;
}

async function runComfyInline(mode, promptText, attachedImg = null) {
  const genCfg = state.config.generation_defaults || {};
  let wfName = genCfg.workflow || "flux_schnell_gguf_api.json";
  let label = "FLUX.1-schnell";
  if (mode === "video") {
    wfName = genCfg.video_workflow || "ltx_video_fp8_api.json";
    label = "LTX-Video";
  } else if (mode === "edit") {
    wfName = genCfg.edit_workflow || "flux_kontext_edit_api.json";
    label = "FLUX.1-Kontext Edit";
  }

  state.messages.push({ role: "user", content: promptText, images: attachedImg ? [attachedImg.dataUrl] : [] });
  state.messages.push({ role: "assistant", content: `Preparing **${label}** (${wfName})...`, generatedOutputs: [] });
  renderMessages();
  setGenerating(true);

  try {
    let uploadedName = null;
    if (mode === "edit") {
      if (!attachedImg) {
        state.messages[state.messages.length - 1].content =
          "Please attach an image (via **＋** or **🪄 Edit this image**) before running **Edit Image**.";
        renderMessages();
        setGenerating(false);
        return;
      }
      const upRes = await fetch("/api/comfy/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: attachedImg.filename || "edit_input.jpg", data_base64: attachedImg.dataUrl }),
      });
      if (!upRes.ok) {
        state.messages[state.messages.length - 1].content = `[Upload Error] ${await upRes.text()}`;
        renderMessages();
        setGenerating(false);
        return;
      }
      uploadedName = (await upRes.json()).name;
    }

    const res = await fetch("/api/comfy/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workflow_name: wfName,
        prompt: promptText,
        width: mode === "video" ? 768 : genCfg.width || 768,
        height: mode === "video" ? 512 : genCfg.height || 768,
        steps: mode === "video" ? 8 : mode === "edit" ? 16 : genCfg.steps || 4,
        seed: -1,
        image_name: uploadedName,
      }),
    });
    if (!res.ok) {
      state.messages[state.messages.length - 1].content = `[ComfyUI Error] ${await res.text()}`;
      renderMessages();
      setGenerating(false);
      return;
    }
    const { prompt_id } = await res.json();
    while (state.generating) {
      await new Promise((r) => setTimeout(r, 1500));
      const st = await (await fetch(`/api/comfy/status/${prompt_id}`)).json();
      if (st.done) {
        state.messages[state.messages.length - 1].content = `Generated via **${wfName}**:`;
        state.messages[state.messages.length - 1].generatedOutputs = st.outputs || [];
        renderMessages();
        await loadOutputs();
        break;
      } else {
        state.messages[state.messages.length - 1].content = `Generating (${st.running} active, ${st.pending} queued)...`;
        renderMessages();
      }
    }
  } catch (err) {
    state.messages[state.messages.length - 1].content = `[ComfyUI Error] ${err}`;
    renderMessages();
  }
  setGenerating(false);
  await saveCurrentSession();
}

async function sendChat() {
  if (state.generating) {
    state.abortController?.abort();
    setGenerating(false);
    return;
  }

  const input = $("chatInput");
  const text = input.value.trim();
  const mode = $("modeSelect").value;

  // Auto-attach live screen frame if Share Screen is active
  if ((state.screenStream || state.nativeScreenActive) && $("autoAttachScreenChk").checked && mode !== "image" && mode !== "video") {
    let frame = null;
    if (state.nativeScreenActive) {
      try {
        frame = await captureNativeScreenFrame();
      } catch {
        frame = state.lastScreenFrame;
      }
    } else {
      frame = captureScreenFrame(768) || state.lastScreenFrame;
    }
    if (frame) {
      state.attachments.push({ kind: "image", label: "screen_capture.jpg", frames: [frame] });
    }
  }

  if (!text && !state.attachments.length) return;
  input.value = "";
  autoResizeTextarea();

  if (mode === "image" || mode === "video" || mode === "edit") {
    const firstImg = state.attachments.find((a) => a.kind === "image");
    const imgPayload = firstImg ? { filename: firstImg.label, dataUrl: firstImg.frames[0] } : null;
    state.attachments = [];
    renderAttachments();
    await runComfyInline(mode, text || "Enhance lighting and details", imgPayload);
    return;
  }

  const flatImages = state.attachments.filter((a) => a.kind === "image" || a.kind === "video").flatMap((a) => a.frames);
  const attachedDocs = state.attachments.filter((a) => a.kind === "doc");
  const manualSkills = state.attachments.filter((a) => a.kind === "skill").map((a) => a.label);
  const docIds = attachedDocs.map((d) => d.doc_id).filter(Boolean);

  const promptLabel =
    text ||
    (state.attachments.some((a) => a.kind === "video")
      ? "Analyze this video based on the extracted frames."
      : attachedDocs.length
      ? "Summarize and analyze the attached file(s)."
      : "Describe what is shown here.");

  state.attachments = [];
  renderAttachments();

  const userMsg = { role: "user", content: promptLabel, images: flatImages, docs: attachedDocs, redacted: [] };
  const assistantMsg = {
    role: "assistant",
    content: flatImages.length && state.activeModelProfile !== "qwen3-vl-4b" ? "_Switching to Vision model..._" : "",
    reasoning: "",
    activatedSkills: [],
    verification: null,
    codeSanity: null,
    finishReason: null,
  };
  state.messages.push(userMsg, assistantMsg);
  renderMessages();

  if (flatImages.length && state.activeModelProfile !== "qwen3-vl-4b") {
    const ok = await ensureVisionModelReady("Switching to Vision model...");
    assistantMsg.content = ok ? "" : "[Error] Failed to switch to Qwen3-VL-4B vision model.";
    renderMessages();
    if (!ok) return;
  }

  const apiMessages = buildApiMessages();
  await streamAssistantTurn(assistantMsg, userMsg, apiMessages, {
    mode,
    manualSkills,
    docIds,
  });
}

async function submitEditedMessage(idx, newText) {
  if (state.generating) return;
  const trimmed = (newText || "").trim();
  if (!trimmed) return;
  const target = state.messages[idx];
  if (!target || target.role !== "user") return;

  state.editingIndex = null;
  target.content = trimmed;
  target.redacted = [];
  state.messages = state.messages.slice(0, idx + 1);

  const hasImgs = Array.isArray(target.images) && target.images.length > 0;
  const assistantMsg = {
    role: "assistant",
    content: hasImgs && state.activeModelProfile !== "qwen3-vl-4b" ? "_Switching to Vision model..._" : "",
    reasoning: "",
    activatedSkills: [],
    verification: null,
    codeSanity: null,
    finishReason: null,
  };
  state.messages.push(assistantMsg);
  renderMessages();

  if (hasImgs && state.activeModelProfile !== "qwen3-vl-4b") {
    const ok = await ensureVisionModelReady("Switching to Vision model...");
    assistantMsg.content = ok ? "" : "[Error] Failed to switch to Qwen3-VL-4B vision model.";
    renderMessages();
    if (!ok) return;
  }

  const docIds = (target.docs || []).map((d) => d.doc_id).filter(Boolean);
  const apiMessages = buildApiMessages();
  await streamAssistantTurn(assistantMsg, target, apiMessages, {
    mode: $("modeSelect")?.value || "fast",
    docIds,
  });
}

async function streamAssistantTurn(assistantMsg, userMsg, apiMessages, opts = {}) {
  const mode = opts.mode || $("modeSelect").value;
  const manualSkills = opts.manualSkills || [];
  const docIds = opts.docIds || [];
  state.abortController = new AbortController();
  setGenerating(true);

  try {
    const resp = await fetch("/api/chat/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: state.abortController.signal,
      body: JSON.stringify({
        messages: apiMessages,
        mode,
        auto_skills: opts.skipExtras ? false : state.autoSkills,
        manual_skills: manualSkills,
        doc_ids: docIds,
        verify: opts.skipExtras ? false : state.verifyEnabled,
        security_audit: opts.skipExtras ? false : state.securityAudit,
      }),
    });
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const raw = line.slice(5).trim();
        if (raw === "[DONE]") continue;
        try {
          const parsed = JSON.parse(raw);
          if (parsed.status && !assistantMsg.content) {
            const box = $("messagesContainer");
            const bodyEl = box.lastElementChild?.querySelector(".msg-body");
            if (bodyEl) renderMarkdownSafe(bodyEl, `_${parsed.status}_`);
            continue;
          }
          if (parsed.redacted && userMsg) userMsg.redacted = parsed.redacted;
          if (parsed.activated_skills) assistantMsg.activatedSkills = parsed.activated_skills;
          if (parsed.error) assistantMsg.content += `\n[Error] ${parsed.error}`;
          if (parsed.reasoning) assistantMsg.reasoning += parsed.reasoning;
          if (parsed.content) assistantMsg.content += parsed.content;
          if (parsed.verification) assistantMsg.verification = parsed.verification;
          if (parsed.code_sanity) assistantMsg.codeSanity = parsed.code_sanity;
          if (parsed.server_executed) assistantMsg.serverExecuted = true;
          if (parsed.finish_reason) assistantMsg.finishReason = parsed.finish_reason;

          const box = $("messagesContainer");
          const lastBubble = box.lastElementChild;
          const bodyEl = lastBubble ? lastBubble.querySelector(".msg-body") : null;
          if (
            bodyEl &&
            !parsed.redacted &&
            !parsed.activated_skills &&
            !parsed.verification &&
            !parsed.code_sanity &&
            !parsed.finish_reason &&
            !parsed.reasoning
          ) {
            renderMarkdownSafe(bodyEl, assistantMsg.content || "");
            $("chatCanvas").scrollTop = $("chatCanvas").scrollHeight;
            continue;
          }
          renderMessages();
        } catch {}
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      assistantMsg.content += `\n[Connection Error] ${err}`;
      renderMessages();
    }
  }

  setGenerating(false);
  if (mode === "laptop" && !assistantMsg.serverExecuted && assistantMsg.content.trim()) {
    await executeLaptopActions(assistantMsg);
  }
  renderMessages();
  await saveCurrentSession();
}

async function executeLaptopActions(assistantMsg) {
  try {
    let raw = assistantMsg.content.trim();
    raw = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) {
      assistantMsg.content += "\n\n**Laptop Execution:** No valid JSON action list returned.";
      return;
    }
    const actions = JSON.parse(m[0]);
    if (!Array.isArray(actions) || !actions.length) return;
    const res = await fetch("/api/mac/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actions }),
    });
    if (!res.ok) {
      assistantMsg.content = `**Laptop Execution Error:** ${await res.text()}`;
      return;
    }
    const data = await res.json();
    const lines = (data.results || []).map(
      (r) => `- **${r.ok ? "✓" : "✕"} ${r.action}**: ${r.detail}`
    );
    assistantMsg.content = `**Executed on Mac:**\n\n${lines.join("\n")}`;
  } catch (err) {
    assistantMsg.content += `\n\n**Laptop Execution Failed:** ${err}`;
  }
}

async function continueAssistantMessage(assistantMsg) {
  if (state.generating || !assistantMsg) return;
  assistantMsg.finishReason = null;
  assistantMsg.codeSanity = null;
  const idx = state.messages.indexOf(assistantMsg);
  const historySlice = (idx >= 0 ? state.messages.slice(0, idx + 1) : state.messages).map((m) => ({
    role: m.role,
    content: typeof m.content === "string" ? m.content : String(m.content || ""),
  }));
  const apiMessages = [];
  if (state.config.system_prompt) apiMessages.push({ role: "system", content: state.config.system_prompt });
  apiMessages.push(...historySlice, {
    role: "user",
    content: "Continue seamlessly from the exact character where your previous reply stopped. Do not repeat anything already written.",
  });
  await streamAssistantTurn(assistantMsg, null, apiMessages, { mode: $("modeSelect").value, skipExtras: true });
}

async function requestCodeFix(errorSummary) {
  if (state.generating) return;
  $("chatInput").value = `Fix the syntax error in your previous code (${errorSummary}) and output the complete corrected code block only.`;
  await sendChat();
}

function autoResizeTextarea() {
  const el = $("chatInput");
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 160) + "px";
}

// --- Studio Functions ---
async function loadWorkflowsAndOutputs() {
  const res = await fetch("/api/workflows");
  if (!res.ok) return;
  const wfs = await res.json();
  const sel = $("wfSelect");
  sel.innerHTML = "";
  wfs.forEach((name) => {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    sel.appendChild(opt);
  });
  const preferred = state.config.generation_defaults?.workflow || "flux_schnell_gguf_api.json";
  if (wfs.includes(preferred)) sel.value = preferred;
  if (wfs.length) await loadWorkflowDefaults(sel.value);
  await loadOutputs();
}

async function loadWorkflowDefaults(name) {
  const wf = await (await fetch(`/api/workflows/${encodeURIComponent(name)}`)).json();
  let promptSet = false;
  for (const node of Object.values(wf)) {
    if (!node || typeof node !== "object") continue;
    const inputs = node.inputs || {};
    if (node.class_type === "CLIPTextEncode" && inputs.text && !promptSet) {
      $("wfPrompt").value = inputs.text;
      promptSet = true;
    }
    if (inputs.width) $("wfWidth").value = inputs.width;
    if (inputs.height) $("wfHeight").value = inputs.height;
    if (inputs.steps) $("wfSteps").value = inputs.steps;
  }
}

async function loadOutputs() {
  const res = await fetch("/api/outputs");
  if (!res.ok) return;
  const outs = await res.json();
  const gal = $("outputsGallery");
  gal.innerHTML = "";
  if (!outs.length) {
    gal.innerHTML = `<div class="muted">No generated images/videos in ./outputs yet.</div>`;
    return;
  }
  outs.forEach((o) => {
    const isVid = /\.(mp4|webm)$/i.test(o.name);
    const card = document.createElement("div");
    card.className = "gallery-item";
    if (isVid) {
      const v = document.createElement("video");
      v.src = o.url;
      v.controls = true;
      card.appendChild(v);
    } else {
      const a = document.createElement("a");
      a.href = o.url;
      a.target = "_blank";
      const img = document.createElement("img");
      img.src = o.url;
      a.appendChild(img);
      card.appendChild(a);
    }
    const meta = document.createElement("div");
    meta.className = "gallery-meta";
    meta.innerHTML = `<span>${escapeHtml(o.name)}</span><span>${o.size_mb} MB</span>`;
    card.appendChild(meta);
    gal.appendChild(card);
  });
}

$("wfSelect").addEventListener("change", (e) => loadWorkflowDefaults(e.target.value));

async function setStudioReferenceFile(file) {
  if (!file || !file.type.startsWith("image/")) return;
  const dataUrl = await compressImageBlob(file, 1024);
  state.studioRefImage = { filename: file.name, dataUrl };
  $("studioRefImg").src = dataUrl;
  $("studioRefName").textContent = file.name;
  $("studioRefPreview").style.display = "flex";
}

$("studioDropzone")?.addEventListener("click", (e) => {
  if (e.target !== $("studioImageInput")) $("studioImageInput")?.click();
});
$("studioImageInput")?.addEventListener("change", (e) => setStudioReferenceFile(e.target.files?.[0]));
$("studioDropzone")?.addEventListener("dragover", (e) => {
  e.preventDefault();
  $("studioDropzone").classList.add("dragover");
});
$("studioDropzone")?.addEventListener("dragleave", () => $("studioDropzone").classList.remove("dragover"));
$("studioDropzone")?.addEventListener("drop", (e) => {
  e.preventDefault();
  $("studioDropzone").classList.remove("dragover");
  setStudioReferenceFile(e.dataTransfer?.files?.[0]);
});
$("studioClearRefBtn")?.addEventListener("click", () => {
  state.studioRefImage = null;
  $("studioImageInput").value = "";
  $("studioRefPreview").style.display = "none";
});

function setStudioProgress(pct, text) {
  const wrap = $("comfyProgressWrap");
  const bar = $("comfyProgressBar");
  if (wrap) wrap.style.display = "flex";
  if (bar) bar.style.width = `${Math.max(5, Math.min(100, pct))}%`;
  $("comfyProgress").textContent = text;
}

async function pollComfyPrompt(promptId, startMs, labelPrefix = "") {
  while (true) {
    await new Promise((r) => setTimeout(r, 1200));
    const res = await fetch(`/api/comfy/status/${promptId}`);
    if (!res.ok) throw new Error(await res.text());
    const st = await res.json();
    const elapsed = Math.round((Date.now() - startMs) / 1000);
    if (st.done) {
      return { outputs: st.outputs || [], elapsed };
    }
    const pct = st.running > 0 ? Math.min(92, 20 + elapsed * 2) : 15;
    const stateLabel = st.running > 0 ? "Generating in ComfyUI" : `Queued (${st.pending} ahead)`;
    setStudioProgress(pct, `${labelPrefix}${stateLabel}... ${elapsed}s elapsed`);
  }
}

$("queueComfyBtn")?.addEventListener("click", async () => {
  const promptText = ($("wfPrompt").value || "").trim();
  if (!promptText && !state.studioRefImage) {
    return alert("Describe the image you want to create, or upload an image to edit.");
  }

  const wfOpts = Array.from($("wfSelect")?.options || []).map((o) => o.value);
  const outType = $("studioTypeSelect")?.value || "image";
  let wfName = $("wfSelect").value;
  if (outType === "video" && wfOpts.includes("ltx_video_fp8_api.json")) {
    wfName = "ltx_video_fp8_api.json";
    $("wfSelect").value = wfName;
  } else if (state.studioRefImage) {
    if (wfOpts.includes("sdxl_turbo_edit_api.json")) {
      wfName = "sdxl_turbo_edit_api.json";
    } else if (wfOpts.includes("flux_kontext_edit_api.json")) {
      wfName = "flux_kontext_edit_api.json";
    }
    $("wfSelect").value = wfName;
  } else if (wfOpts.includes("sdxl_turbo_create_api.json")) {
    wfName = "sdxl_turbo_create_api.json";
    $("wfSelect").value = wfName;
  } else if (wfOpts.includes("flux_schnell_gguf_api.json")) {
    wfName = "flux_schnell_gguf_api.json";
    $("wfSelect").value = wfName;
  }
  if (!wfName) return alert("No workflow found in ./workflows/");

  const batchSize = outType === "video" ? 1 : Math.max(1, Math.min(4, Number($("wfBatchSize")?.value) || 1));
  const isKontextEdit = wfName.includes("kontext");
  const isSdxlEdit = wfName.includes("sdxl_turbo_edit");
  const isEditFlow = isKontextEdit || isSdxlEdit;
  const isVideo = wfName.includes("ltx_video");
  const stepsVal = isVideo
    ? 8
    : isKontextEdit
    ? Math.min(Number($("wfSteps").value) === 4 ? 8 : Number($("wfSteps").value) || 8, 24)
    : isSdxlEdit
    ? 6
    : Number($("wfSteps").value) || 4;
  const reqW = isVideo ? 576 : Number($("wfWidth").value) || 512;
  const reqH = isVideo ? 384 : Number($("wfHeight").value) || 512;

  const btn = $("queueComfyBtn");
  btn.disabled = true;
  const startMs = Date.now();
  setStudioProgress(8, "Starting generation...");

  try {
    let uploadedName = null;
    if (state.studioRefImage) {
      setStudioProgress(12, "Uploading image...");
      const upRes = await fetch("/api/comfy/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: state.studioRefImage.filename, data_base64: state.studioRefImage.dataUrl }),
      });
      if (!upRes.ok) {
        setStudioProgress(100, `Upload Error: ${await upRes.text()}`);
        return;
      }
      uploadedName = (await upRes.json()).name;
    }

    const runs = isEditFlow ? batchSize : 1;
    let totalOutputs = 0;
    for (let i = 0; i < runs; i++) {
      const prefix = runs > 1 ? `Image ${i + 1}/${runs}: ` : "";
      setStudioProgress(16, `${prefix}Queuing in ComfyUI...`);
      const res = await fetch("/api/comfy/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workflow_name: wfName,
          prompt: promptText || "Enhance lighting, color grading, and crisp photographic detail",
          negative_prompt: $("wfNegPrompt").value,
          width: reqW,
          height: reqH,
          steps: stepsVal,
          batch_size: isEditFlow ? 1 : batchSize,
          seed: Number($("wfSeed").value),
          image_name: uploadedName,
        }),
      });
      if (!res.ok) {
        setStudioProgress(100, `Error: ${await res.text()}`);
        return;
      }
      const { prompt_id } = await res.json();
      const done = await pollComfyPrompt(prompt_id, startMs, prefix);
      totalOutputs += done.outputs.length;
      await loadOutputs();
    }
    const totalSec = Math.round((Date.now() - startMs) / 1000);
    setStudioProgress(100, `✓ Done! Generated ${totalOutputs} image(s) in ${totalSec}s.`);
  } catch (err) {
    setStudioProgress(100, `Error: ${err?.message || err}`);
  } finally {
    btn.disabled = false;
  }
});

function closeMobileDrawer() {
  $("appShell")?.classList.remove("mobile-drawer-open");
}

function toggleSidebarOrDrawer() {
  const shell = $("appShell");
  if (!shell) return;
  if (window.innerWidth < 768) {
    shell.classList.toggle("mobile-drawer-open");
  } else {
    shell.classList.toggle("sidebar-collapsed");
  }
}

function startNewChat() {
  state.sessionId = null;
  state.messages = [];
  state.attachments = [];
  state.editingIndex = null;
  renderAttachments();
  renderMessages();
  loadHistoryList();
  closeMobileDrawer();
}

// --- Navigation, Events & Boot ---
document.querySelectorAll(".nav-btn[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    btn.classList.add("active");
    $(`view-${btn.dataset.view}`)?.classList.add("active");
    if (btn.dataset.view === "system") refreshAuditLogs();
    if (btn.dataset.view === "training") loadTrainingData();
    closeMobileDrawer();
  });
});

$("toggleSidebarBtn")?.addEventListener("click", toggleSidebarOrDrawer);
$("mobileMenuBtn")?.addEventListener("click", toggleSidebarOrDrawer);
$("sidebarBackdrop")?.addEventListener("click", closeMobileDrawer);
$("mobileNewChatBtn")?.addEventListener("click", startNewChat);

$("statusPopoverBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  $("statusPopover").classList.toggle("open");
});
$("plusMenuBtn").addEventListener("click", () => $("mediaFileInput").click());
document.addEventListener("click", () => {
  $("statusPopover").classList.remove("open");
  $("skillAutocomplete").classList.remove("open");
});

$("autoSkillsToggle").addEventListener("click", () => {
  state.autoSkills = !state.autoSkills;
  $("autoSkillsToggle").classList.toggle("on", state.autoSkills);
});
$("verifyToggle").addEventListener("click", () => {
  state.verifyEnabled = !state.verifyEnabled;
  $("verifyToggle").classList.toggle("on", state.verifyEnabled);
});
$("securityAuditToggle").addEventListener("click", () => {
  state.securityAudit = !state.securityAudit;
  $("securityAuditToggle").classList.toggle("on", state.securityAudit);
});

$("shareScreenBtn")?.addEventListener("click", startScreenShare);
$("stopShareBtn")?.addEventListener("click", stopScreenShare);
$("copilotWatchChk").addEventListener("change", updateCopilotTimer);
$("copilotIntervalSel").addEventListener("change", updateCopilotTimer);
$("pipFixBtn").addEventListener("click", () => triggerScreenQuickPrompt("Identify the error shown on my screen and explain how to fix it."));
$("pipExplainBtn").addEventListener("click", () => triggerScreenQuickPrompt("Explain what is currently shown on my screen."));
$("pipAuditBtn").addEventListener("click", () => triggerScreenQuickPrompt("Perform a defensive security and code audit of what is shown on my screen.", true));

$("mediaFileInput").addEventListener("change", (e) => handleFiles(e.target.files));

$("chatInput").addEventListener("input", () => {
  autoResizeTextarea();
  handleSkillAutocomplete();
});
$("chatInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    sendChat();
  }
});
$("chatInput").addEventListener("paste", (e) => {
  const items = e.clipboardData?.files;
  if (items && items.length) handleFiles(items);
});

const pill = $("promptPill");
pill.addEventListener("dragover", (e) => {
  e.preventDefault();
  pill.classList.add("dragover");
});
pill.addEventListener("dragleave", () => pill.classList.remove("dragover"));
pill.addEventListener("drop", (e) => {
  e.preventDefault();
  pill.classList.remove("dragover");
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

$("sendChatBtn")?.addEventListener("click", sendChat);
$("newChatBtn")?.addEventListener("click", startNewChat);

$("openSkillsBrowserBtn")?.addEventListener("click", () => {
  $("skillsModal")?.classList.add("open");
  searchSkillsModal();
  closeMobileDrawer();
});
$("closeSkillsModalBtn").addEventListener("click", () => $("skillsModal").classList.remove("open"));
$("skillsSearchInput").addEventListener("input", searchSkillsModal);
$("rebuildSkillsBtn").addEventListener("click", async () => {
  await fetch("/api/skills/sync", { method: "POST" });
  await searchSkillsModal();
  await refreshSystemStatus();
});

$("themeToggleBtn").addEventListener("click", async () => {
  const isLight = !document.body.classList.contains("light");
  const nextTheme = isLight
    ? { mode: "light", bg_primary: "#ffffff", bg_secondary: "#f0f4f9", bg_card: "#f0f4f9", text_primary: "#1f1f1f", text_muted: "#5f6368", accent: "#1a73e8", accent_hover: "#174ea6", border_color: "#dce1e8" }
    : { mode: "dark", bg_primary: "#131314", bg_secondary: "#1e1f20", bg_card: "#1e1f20", text_primary: "#e3e3e3", text_muted: "#9aa0a6", accent: "#8ab4f8", accent_hover: "#aecbfa", border_color: "#2f3136" };
  state.config.theme = { ...(state.config.theme || {}), ...nextTheme };
  applyTheme(state.config);
  await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: state.config.theme }) });
});

$("refreshStatusBtn").addEventListener("click", refreshSystemStatus);
$("refreshSystemBtn").addEventListener("click", () => {
  refreshSystemStatus();
  refreshAuditLogs();
});
$("refreshAuditBtn").addEventListener("click", refreshAuditLogs);
$("refreshStudioBtn").addEventListener("click", loadWorkflowsAndOutputs);
$("headerModelSelect").addEventListener("change", (e) => switchModelProfile(e.target.value));

// --- Offline Training Tab ---
let pendingTrainFiles = [];

function renderTrainQueue() {
  const el = $("trainQueueList");
  if (!pendingTrainFiles.length) {
    el.textContent = "No files queued yet.";
    return;
  }
  el.textContent = `Queued (${pendingTrainFiles.length}): ` + pendingTrainFiles.map((f) => f.name).join(", ");
}

$("trainDropzone")?.addEventListener("click", (e) => {
  if (e.target !== $("trainFileInput")) $("trainFileInput")?.click();
});
$("trainFileInput").addEventListener("change", (e) => {
  pendingTrainFiles = Array.from(e.target.files || []);
  renderTrainQueue();
});
$("trainDropzone").addEventListener("dragover", (e) => {
  e.preventDefault();
  $("trainDropzone").classList.add("dragover");
});
$("trainDropzone").addEventListener("dragleave", () => $("trainDropzone").classList.remove("dragover"));
$("trainDropzone").addEventListener("drop", (e) => {
  e.preventDefault();
  $("trainDropzone").classList.remove("dragover");
  if (e.dataTransfer?.files?.length) {
    pendingTrainFiles = Array.from(e.dataTransfer.files);
    renderTrainQueue();
  }
});

$("applyTrainRuleBtn").addEventListener("click", async () => {
  const ruleText = $("trainRuleInput").value.trim();
  if (!ruleText) return alert("Enter a rule or persona instruction first.");
  $("trainRuleStatus").textContent = "Applying...";
  const res = await fetch("/api/training/rules", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rule_text: ruleText,
      mode: $("trainRuleMode").value,
      user_example: $("trainRuleUserEx").value.trim(),
      assistant_example: $("trainRuleAsstEx").value.trim(),
    }),
  });
  if (res.ok) {
    $("trainRuleInput").value = "";
    $("trainRuleUserEx").value = "";
    $("trainRuleAsstEx").value = "";
    $("trainRuleStatus").textContent = "✓ Rules updated & saved";
    await loadConfigAndMemory();
    await loadTrainingData();
  } else {
    $("trainRuleStatus").textContent = "Error applying rule";
  }
});

$("trainIngestBtn")?.addEventListener("click", async () => {
  if (!pendingTrainFiles.length) return alert("Select or drop .md/.txt/.py/.js/.json/.pdf files first.");
  const btn = $("trainIngestBtn");
  btn.disabled = true;
  $("trainIngestStatus").textContent = "Indexing...";
  try {
    const filesPayload = [];
    for (const f of pendingTrainFiles) {
      filesPayload.push({ filename: f.name || "document.txt", data_base64: await readFileAsDataUrl(f) });
    }
    const res = await fetch("/api/training/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files: filesPayload }),
    });
    if (res.ok) {
      const data = await res.json();
      pendingTrainFiles = [];
      $("trainFileInput").value = "";
      renderTrainQueue();
      $("trainIngestStatus").textContent = `✓ Trained ${data.ingested.length} file(s) (Skills: ${data.skills_total})`;
      await loadTrainingData();
      await refreshSystemStatus();
    } else {
      let detail = `HTTP ${res.status}`;
      try {
        const errData = await res.json();
        if (errData && errData.detail) detail = typeof errData.detail === "string" ? errData.detail : JSON.stringify(errData.detail);
      } catch {
        try {
          detail = (await res.text()) || detail;
        } catch {}
      }
      $("trainIngestStatus").textContent = `Ingest error: ${detail}`;
    }
  } catch (err) {
    $("trainIngestStatus").textContent = `Ingest error: ${err?.message || err}`;
  } finally {
    btn.disabled = false;
  }
});

async function loadTrainingData() {
  const res = await fetch("/api/training/list");
  if (!res.ok) return;
  const data = await res.json();

  const docsEl = $("trainedDocsList");
  docsEl.innerHTML = "";
  if (!data.docs.length) {
    docsEl.textContent = "No trained documents indexed yet.";
  } else {
    data.docs.forEach((d) => {
      const row = document.createElement("div");
      row.className = "audit-row";
      row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
      const meta = document.createElement("span");
      meta.textContent = `${d.filename} (${d.chunks} chunks${d.custom_skill ? ", skill: " + d.custom_skill : ""})`;
      const del = document.createElement("button");
      del.className = "btn secondary";
      del.style.cssText = "padding:3px 9px;font-size:11px;";
      del.textContent = "Delete";
      del.addEventListener("click", async () => {
        await fetch(`/api/training/doc/${d.doc_id}`, { method: "DELETE" });
        await loadTrainingData();
        await refreshSystemStatus();
      });
      row.append(meta, del);
      docsEl.appendChild(row);
    });
  }

  const qaEl = $("trainedQaList");
  qaEl.innerHTML = "";
  if (!data.dataset.length) {
    qaEl.textContent = "No dataset rules or Q&A pairs saved yet.";
  } else {
    data.dataset.forEach((item) => {
      const row = document.createElement("div");
      row.className = "audit-row";
      row.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:8px;";
      const txt = document.createElement("span");
      txt.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      txt.textContent = `[${item.kind}] ${item.instruction}`;
      const btns = document.createElement("span");
      btns.style.cssText = "display:flex;gap:4px;";

      const editBtn = document.createElement("button");
      editBtn.className = "btn secondary";
      editBtn.style.cssText = "padding:3px 8px;font-size:11px;";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", async () => {
        const nextInst = prompt("Edit instruction:", item.instruction);
        if (nextInst === null) return;
        const nextOut = prompt("Edit ideal output:", item.output);
        if (nextOut === null) return;
        await fetch(`/api/training/dataset/${item.idx}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ instruction: nextInst, output: nextOut }),
        });
        await loadTrainingData();
      });

      const delBtn = document.createElement("button");
      delBtn.className = "btn secondary";
      delBtn.style.cssText = "padding:3px 8px;font-size:11px;";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        await fetch(`/api/training/dataset/${item.idx}`, { method: "DELETE" });
        await loadTrainingData();
      });
      btns.append(editBtn, delBtn);
      row.append(txt, btns);
      qaEl.appendChild(row);
    });
  }
}

$("refreshTrainedBtn").addEventListener("click", loadTrainingData);

$("saveSettingsBtn").addEventListener("click", async () => {
  const styleExamples = [];
  if ($("ex1User").value.trim() && $("ex1Assistant").value.trim()) {
    styleExamples.push({ user: $("ex1User").value.trim(), assistant: $("ex1Assistant").value.trim() });
  }
  if ($("ex2User").value.trim() && $("ex2Assistant").value.trim()) {
    styleExamples.push({ user: $("ex2User").value.trim(), assistant: $("ex2Assistant").value.trim() });
  }

  const updated = {
    ...state.config,
    app_title: $("cfgTitle").value,
    llm_profile: $("cfgLlmProfile").value,
    llm_endpoint: $("cfgLlmUrl").value,
    comfy_endpoint: $("cfgComfyUrl").value,
    temperature: Number($("cfgTemp").value),
    top_p: Number($("cfgTopP").value),
    repeat_penalty: Number($("cfgRepeatPenalty").value),
    max_tokens: Number($("cfgMaxTokens").value),
    system_prompt: $("cfgSysPrompt").value,
    style_examples: styleExamples,
    theme: {
      ...(state.config.theme || {}),
      accent: $("cfgAccent").value,
      bg_primary: $("cfgBgPrimary").value,
      bg_secondary: $("cfgBgSecondary").value,
      bg_card: $("cfgBgSecondary").value,
      border_radius: $("cfgRadius").value,
    },
  };
  await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(updated) });

  const memPayload = {
    user_preferences: $("memPrefs").value.split("\n").map((s) => s.trim()).filter(Boolean),
    project_facts: $("memFacts").value.split("\n").map((s) => s.trim()).filter(Boolean),
    custom_instructions: $("memCustom").value.trim(),
  };
  await fetch("/api/memory", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(memPayload) });

  state.config = updated;
  state.memory = memPayload;
  applyTheme(updated);
  alert("Saved ui_config.json and memory.json!");
});

// Boot
(async () => {
  await loadConfigAndMemory();
  await refreshSystemStatus();
  await loadHistoryList();
  await loadWorkflowsAndOutputs();
})();
