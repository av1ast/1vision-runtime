const elements = {
  navLinks: [...document.querySelectorAll("[data-view-target]")],
  views: [...document.querySelectorAll("[data-view]")],
  catalogState: document.querySelector("#catalog-state"),
  grid: document.querySelector("#workflow-grid"),
  panel: document.querySelector("#job-panel"),
  kicker: document.querySelector("#job-kicker"),
  title: document.querySelector("#job-title"),
  percent: document.querySelector("#job-percent"),
  track: document.querySelector("#job-panel .progress-track"),
  fill: document.querySelector("#progress-fill"),
  message: document.querySelector("#job-message"),
  metrics: document.querySelector("#job-metrics"),
  warnings: document.querySelector("#job-warnings"),
  error: document.querySelector("#job-error"),
  cancel: document.querySelector("#cancel-button"),
  restart: document.querySelector("#restart-button"),
  comfy: document.querySelector("#comfy-button"),
  debugButton: document.querySelector("#debug-button"),
  debugReport: document.querySelector("#debug-report"),
  debugReportText: document.querySelector("#debug-report-text"),
  debugCopy: document.querySelector("#debug-copy"),
  debugDownload: document.querySelector("#debug-download"),
  modelDraftList: document.querySelector("#model-draft-list"),
  modelQueueList: document.querySelector("#model-queue-list"),
  customQueueState: document.querySelector("#custom-queue-state"),
  downloadedModelList: document.querySelector("#downloaded-model-list"),
  downloadedModelState: document.querySelector("#downloaded-model-state"),
  nodeDraftList: document.querySelector("#node-draft-list"),
  nodeQueueList: document.querySelector("#node-queue-list"),
  customNodeQueueState: document.querySelector("#custom-node-queue-state"),
  installedNodeList: document.querySelector("#installed-node-list"),
  installedNodeState: document.querySelector("#installed-node-state"),
  customNodeRestart: document.querySelector("#custom-node-restart-button"),
  customNodeRestartError: document.querySelector("#custom-node-restart-error"),
  outputFilters: [...document.querySelectorAll("[data-output-filter]")],
  outputsState: document.querySelector("#outputs-state"),
  outputsGrid: document.querySelector("#outputs-grid"),
  outputsRefresh: document.querySelector("#outputs-refresh"),
  outputsClear: document.querySelector("#outputs-clear"),
  outputsDownload: document.querySelector("#outputs-download"),
  outputsZipForm: document.querySelector("#outputs-zip-form"),
  outputsZipPaths: document.querySelector("#outputs-zip-paths"),
};

// One list, used by both selectView and initialise. Keeping two copies is what let
// a new view silently fall through to Workflows.
const VIEW_NAMES = ["workflows", "custom-models", "custom-nodes", "outputs"];

const runningStates = new Set(["running"]);
let selectedView = "workflows";
let workflows = [];
let activeWorkflowId = null;
let pollTimer = null;
let customPollTimer = null;
let customNodePollTimer = null;
let comfyRestartPollTimer = null;
let modelLocations = [];
let draftSequence = 0;
let modelDrafts = [];
let nodeDraftSequence = 0;
let nodeDrafts = [];
let outputs = [];
let outputFilter = "all";
const selectedOutputs = new Set();

function escapeText(value) {
  const node = document.createElement("span");
  node.textContent = String(value ?? "");
  return node.innerHTML;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** index;
  const digits = index >= 3 ? 2 : index >= 2 ? 1 : 0;
  return `${value.toFixed(digits)} ${units[index]}`;
}

function comfyUrl(serverUrl) {
  if (serverUrl) return serverUrl;
  const host = window.location.hostname;
  const proxyMatch = host.match(/^(.+)-\d+\.proxy\.runpod\.net$/);
  if (proxyMatch) {
    return `https://${proxyMatch[1]}-8188.proxy.runpod.net`;
  }
  return `${window.location.protocol}//${host}:8188`;
}

function selectView(viewName, updateHash = true) {
  const allowedViews = new Set(VIEW_NAMES);
  const selected = allowedViews.has(viewName) ? viewName : "workflows";
  selectedView = selected;
  elements.views.forEach((view) => {
    view.hidden = view.dataset.view !== selected;
  });
  elements.navLinks.forEach((link) => {
    link.classList.toggle("is-active", link.dataset.viewTarget === selected);
  });
  if (updateHash) {
    window.history.replaceState(null, "", `#${selected}`);
  }
  if (selected === "outputs") loadOutputs();
}

function renderWorkflows(isBusy = false) {
  elements.grid.innerHTML = workflows
    .map((workflow, index) => {
      const disabled = workflow.disabled || (isBusy && workflow.id !== activeWorkflowId);
      const selected = workflow.id === activeWorkflowId;
      return `
        <button
          class="workflow-row${selected ? " is-selected" : ""}${isBusy ? " is-busy" : ""}"
          type="button"
          data-workflow-id="${escapeText(workflow.id)}"
          ${disabled ? "disabled" : ""}
          aria-label="${escapeText(workflow.title)}"
        >
          <span class="workflow-number">${String(index + 1).padStart(2, "0")}</span>
          <span class="workflow-body">
            <span class="workflow-title">${escapeText(workflow.title)}</span>
            ${
              workflow.formerly
                ? `<span class="workflow-formerly">Formerly ${escapeText(workflow.formerly)}</span>`
                : ""
            }
            <span class="workflow-description">${escapeText(workflow.description)}</span>
          </span>
          <span class="workflow-aside">
            <span class="workflow-size">${escapeText(workflow.estimated_size || "")}</span>
            <span class="workflow-badge">${escapeText(workflow.badge || "Install")}</span>
          </span>
        </button>
      `;
    })
    .join("");

  elements.grid.querySelectorAll("[data-workflow-id]").forEach((card) => {
    card.addEventListener("click", () => startWorkflow(card.dataset.workflowId));
  });
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.detail || `Request failed (${response.status}).`);
  }
  return data;
}

async function loadCatalog() {
  try {
    const catalog = await fetchJson("/api/catalog");
    workflows = catalog.workflows || [];
    elements.catalogState.textContent = `${workflows.filter((item) => !item.disabled).length} available`;
    renderWorkflows(false);
  } catch (error) {
    elements.catalogState.textContent = "Catalog unavailable";
    elements.grid.innerHTML = `<p class="job-error">${escapeText(error.message)}</p>`;
  }
}

const keyDialog = {
  dialog: document.querySelector("#key-dialog"),
  form: document.querySelector("#key-form"),
  input: document.querySelector("#key-input"),
  error: document.querySelector("#key-error"),
  save: document.querySelector("#key-save"),
  cancel: document.querySelector("#key-cancel"),
  skip: document.querySelector("#key-skip"),
};

// Resolves "saved", "skip" or "cancel". The key is saved before resolving, so a
// wrong one keeps the dialog open with the reason instead of failing mid-install.
function askForKey() {
  return new Promise((resolve) => {
    const { dialog, form, input, error, save, cancel, skip } = keyDialog;
    input.value = "";
    error.hidden = true;
    save.disabled = false;

    const finish = (choice) => {
      form.removeEventListener("submit", onSubmit);
      cancel.removeEventListener("click", onCancel);
      skip.removeEventListener("click", onSkip);
      dialog.removeEventListener("cancel", onCancel);
      dialog.close();
      resolve(choice);
    };
    const onCancel = (event) => {
      event.preventDefault();
      finish("cancel");
    };
    const onSkip = () => finish("skip");
    const onSubmit = async (event) => {
      event.preventDefault();
      save.disabled = true;
      error.hidden = true;
      try {
        await fetchJson("/api/onevision-key", {
          method: "POST",
          body: JSON.stringify({ key: input.value.trim() }),
        });
        finish("saved");
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
        save.disabled = false;
        input.focus();
      }
    };

    form.addEventListener("submit", onSubmit);
    cancel.addEventListener("click", onCancel);
    skip.addEventListener("click", onSkip);
    dialog.addEventListener("cancel", onCancel);
    dialog.showModal();
    input.focus();
  });
}

async function startWorkflow(workflowId) {
  let skipPrivate = false;
  const workflow = workflows.find((item) => item.id === workflowId);
  if (workflow?.needs_onevision_key) {
    const key = await fetchJson("/api/onevision-key").catch(() => ({ saved: false }));
    if (!key.saved) {
      const choice = await askForKey();
      if (choice === "cancel") return;
      skipPrivate = choice === "skip";
    }
  }
  try {
    activeWorkflowId = workflowId;
    renderWorkflows(true);
    const query = skipPrivate ? "?skip_private=true" : "";
    const status = await fetchJson(`/api/install/${encodeURIComponent(workflowId)}${query}`, {
      method: "POST",
    });
    updatePanel(status);
    beginPolling();
    elements.panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (error) {
    renderWorkflows(false);
    showImmediateError(error.message);
  }
}

function showImmediateError(message) {
  elements.panel.hidden = false;
  elements.panel.className = "job-panel is-error";
  elements.panel.dataset.stage = "error";
  elements.kicker.textContent = "ERROR";
  elements.title.textContent = "Could not start workflow";
  elements.percent.textContent = "0%";
  elements.fill.style.width = "0%";
  // Without this a failed start keeps the previous run's byte count and rate.
  elements.metrics.innerHTML = "";
  elements.warnings.textContent = "";
  elements.warnings.hidden = true;
  elements.error.textContent = message;
  elements.error.hidden = false;
  elements.cancel.hidden = true;
  elements.restart.hidden = true;
  elements.comfy.hidden = true;
}

function ratePhase(status) {
  const message = String(status.message || "");
  if (message.startsWith("Placing")) return "saving to disk";
  if (status.stage === "verifying") return "checking the file";
  if (status.stage === "downloading") return "downloading";
  return "working";
}

function updatePanel(status) {
  const percent = Math.max(0, Math.min(100, Number(status.percent || 0)));
  const isComplete = status.status === "complete";
  const isError = status.status === "error";
  const isRunning = runningStates.has(status.status);

  elements.panel.hidden = status.status === "idle";
  elements.panel.className = `job-panel${isComplete ? " is-complete" : ""}${isError ? " is-error" : ""}`;
  // Always set, never conditionally: a stale stage would keep its colour after the
  // panel moved on. className is reassigned above, so this has to be an attribute.
  elements.panel.dataset.stage = String(status.stage || status.status || "idle");
  elements.kicker.textContent = String(status.stage || status.status).toUpperCase();
  elements.title.textContent = status.title || "Workflow setup";
  elements.percent.textContent = `${Math.round(percent)}%`;
  elements.fill.style.width = `${percent}%`;
  elements.track.setAttribute("aria-valuenow", String(Math.round(percent)));
  elements.message.textContent = status.message || "";

  // Separate spans so bytes, rate and the file counter can carry different weights
  // rather than reading as one flat run of text.
  const metrics = [];
  if (status.file_downloaded_bytes > 0 || status.file_total_bytes > 0) {
    const downloaded = formatBytes(status.file_downloaded_bytes);
    const total = formatBytes(status.file_total_bytes);
    metrics.push(
      `<span class="metric-bytes">${escapeText(
        total ? `${downloaded} / ${total}` : downloaded,
      )}</span>`,
    );
  }
  if (status.bytes_per_second > 0) {
    // The phase, not just the number. Both downloading and placing render one big blue
    // rate, distinguished only by the verb in the message above, so "1.10 GB/s" straight
    // after "77.5 MB/s" reads as a wild swing. It is not: one is the pod's internet
    // connection and the other is its local disk. This has misled the author of this
    // codebase more than once, so it will certainly mislead a customer.
    //
    // Derived from what the panel already carries rather than a new status field. The
    // placement reports stage "installing" with a "Placing …" message, which is why the
    // message is consulted and not only the stage.
    metrics.push(
      `<span class="metric-rate">${escapeText(
        `${ratePhase(status)} · ${formatBytes(status.bytes_per_second)}/s`,
      )}</span>`,
    );
  }
  if (status.file_count > 1 && status.file_index > 0) {
    metrics.push(
      `<span class="metric-files">${escapeText(
        `File ${status.file_index} of ${status.file_count}`,
      )}</span>`,
    );
  }
  elements.metrics.innerHTML = metrics.join("");

  const warnings = Array.isArray(status.warnings) ? status.warnings : [];
  elements.warnings.innerHTML = warnings.length
    ? `<strong>Skipped items</strong><ul>${warnings
        .map((warning) => `<li>${escapeText(warning)}</li>`)
        .join("")}</ul>`
    : "";
  elements.warnings.hidden = warnings.length === 0;
  elements.error.textContent = status.error || "";
  elements.error.hidden = !status.error;
  elements.cancel.hidden = !isRunning;
  elements.restart.hidden = !(isComplete && status.restart_required);
  elements.comfy.hidden = !isComplete;
  if (isComplete) {
    elements.comfy.href = comfyUrl(status.comfy_url);
  }

  activeWorkflowId = isRunning || isComplete ? status.workflow_id : null;
  renderWorkflows(isRunning);
}

function beginPolling() {
  window.clearInterval(pollTimer);
  pollTimer = window.setInterval(pollStatus, 500);
}

function restartButtons() {
  return [elements.restart, elements.customNodeRestart];
}

function setRestartButtonsBusy(isBusy) {
  restartButtons().forEach((button) => {
    button.disabled = isBusy;
    button.textContent = isBusy ? "Restarting…" : "Restart ComfyUI";
  });
}

async function refreshAfterComfyRestart() {
  try {
    const status = await fetchJson("/api/status");
    if (status.status !== "idle") updatePanel(status);
  } catch {
    // The workflow status is optional on the custom-nodes page.
  }
  try {
    await loadCustomNodes();
  } catch {
    // Preserve the existing custom-node display during a short proxy interruption.
  }
}

async function pollComfyRestart() {
  try {
    const state = await fetchJson("/api/comfy-restart");
    if (state.status === "restarting") return;
    window.clearInterval(comfyRestartPollTimer);
    setRestartButtonsBusy(false);
    if (state.status === "ready") {
      elements.error.hidden = true;
      elements.customNodeRestartError.hidden = true;
      await refreshAfterComfyRestart();
      return;
    }
    if (state.status === "error") {
      const message = state.error || "ComfyUI restart failed.";
      elements.error.textContent = message;
      elements.error.hidden = elements.panel.hidden;
      elements.customNodeRestartError.textContent = message;
      elements.customNodeRestartError.hidden = false;
    }
  } catch {
    // A short interruption is expected while ComfyUI is restarting.
  }
}

function beginComfyRestartPolling() {
  window.clearInterval(comfyRestartPollTimer);
  comfyRestartPollTimer = window.setInterval(pollComfyRestart, 1000);
}

async function restartComfyUI() {
  setRestartButtonsBusy(true);
  elements.error.hidden = true;
  elements.customNodeRestartError.hidden = true;
  try {
    await fetchJson("/api/comfy-restart", { method: "POST" });
    beginComfyRestartPolling();
  } catch (error) {
    setRestartButtonsBusy(false);
    elements.error.textContent = error.message;
    elements.error.hidden = elements.panel.hidden;
    elements.customNodeRestartError.textContent = error.message;
    elements.customNodeRestartError.hidden = false;
  }
}

async function pollStatus() {
  try {
    const status = await fetchJson("/api/status");
    updatePanel(status);
    if (!runningStates.has(status.status)) {
      window.clearInterval(pollTimer);
    }
  } catch {
    // A short proxy interruption should not discard the visible progress.
  }
}

function createDraft() {
  draftSequence += 1;
  return {
    id: `draft-${draftSequence}`,
    url: "",
    location: "",
    customFolder: "",
  };
}

function locationLabel(location) {
  return location
    .split("/")
    .map((part) => part.replaceAll("_", " "))
    .join(" / ");
}

function locationOptions(selected) {
  const standard = modelLocations
    .map((location) => `
      <option value="${escapeText(location)}" ${selected === location ? "selected" : ""}>
        ${escapeText(locationLabel(location))}
      </option>
    `)
    .join("");
  return `
    <option value="">Model location</option>
    ${standard}
    <option value="__custom__" ${selected === "__custom__" ? "selected" : ""}>+ Create custom folder</option>
  `;
}

function resolvedDraftLocation(draft) {
  return draft.location === "__custom__" ? draft.customFolder.trim() : draft.location;
}

function ensureTrailingDraft() {
  const last = modelDrafts.at(-1);
  if (!last || last.url || last.location || last.customFolder) {
    const draft = createDraft();
    modelDrafts.push(draft);
    elements.modelDraftList.append(createDraftRow(draft));
  }
}

function createDraftRow(draft) {
  const row = document.createElement("div");
  row.className = "model-draft-row";
  row.dataset.draftId = draft.id;
  row.innerHTML = `
    <label class="model-field">
      <span class="sr-only">Model link</span>
      <input class="model-input model-url-input" type="url" placeholder="Model link" autocomplete="off" />
    </label>
    <label class="model-field">
      <span class="sr-only">Model location</span>
      <select class="model-select model-location-select">${locationOptions(draft.location)}</select>
      <input
        class="model-input custom-folder-input"
        type="text"
        placeholder="Custom folder, e.g. sams"
        autocomplete="off"
        ${draft.location === "__custom__" ? "" : "hidden"}
      />
    </label>
    <button class="button button-primary download-model-button" type="button" disabled>Download</button>
    <p class="draft-error" hidden></p>
  `;

  const urlInput = row.querySelector(".model-url-input");
  const locationSelect = row.querySelector(".model-location-select");
  const customFolderInput = row.querySelector(".custom-folder-input");
  const downloadButton = row.querySelector(".download-model-button");
  const error = row.querySelector(".draft-error");
  urlInput.value = draft.url;
  customFolderInput.value = draft.customFolder;

  function syncDraft() {
    draft.url = urlInput.value.trim();
    draft.location = locationSelect.value;
    draft.customFolder = customFolderInput.value;
    customFolderInput.hidden = draft.location !== "__custom__";
    downloadButton.disabled = !(draft.url && resolvedDraftLocation(draft));
    error.hidden = true;
    ensureTrailingDraft();
  }

  urlInput.addEventListener("input", syncDraft);
  locationSelect.addEventListener("change", () => {
    syncDraft();
    if (draft.location === "__custom__") customFolderInput.focus();
  });
  customFolderInput.addEventListener("input", syncDraft);
  downloadButton.addEventListener("click", async () => {
    downloadButton.disabled = true;
    error.hidden = true;
    try {
      await fetchJson("/api/custom-models", {
        method: "POST",
        body: JSON.stringify({
          url: draft.url,
          location: resolvedDraftLocation(draft),
        }),
      });
      modelDrafts = modelDrafts.filter((item) => item.id !== draft.id);
      row.remove();
      ensureTrailingDraft();
      await loadCustomModels();
      beginCustomPolling();
    } catch (requestError) {
      error.textContent = requestError.message;
      error.hidden = false;
      downloadButton.disabled = false;
    }
  });

  return row;
}

function renderDrafts() {
  elements.modelDraftList.innerHTML = "";
  if (!modelDrafts.length) modelDrafts.push(createDraft());
  modelDrafts.forEach((draft) => elements.modelDraftList.append(createDraftRow(draft)));
  ensureTrailingDraft();
}

function modelStatusLabel(status) {
  if (status === "skipped") return "FOUND";
  return String(status || "queued").toUpperCase();
}

function modelJobMarkup(item) {
  const percent = Math.max(0, Math.min(100, Number(item.percent || 0)));
  const metrics = [];
  if (item.downloaded_bytes || item.total_bytes) {
    const downloaded = formatBytes(Number(item.downloaded_bytes || 0));
    const total = formatBytes(Number(item.total_bytes || 0));
    metrics.push(total ? `${downloaded} / ${total}` : downloaded);
  }
  if (item.bytes_per_second > 0) {
    metrics.push(`${formatBytes(Number(item.bytes_per_second))}/s`);
  }
  const path = `models/${item.location}/${item.filename}`;
  return `
    <article class="model-job">
      <div class="model-job-topline">
        <div class="model-job-name">
          <strong title="${escapeText(item.filename)}">${escapeText(item.filename)}</strong>
          <span title="${escapeText(path)}">${escapeText(path)} · ${escapeText(item.source_host)}</span>
        </div>
        <span class="model-status is-${escapeText(item.status)}">${escapeText(modelStatusLabel(item.status))}</span>
      </div>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}">
        <div class="progress-fill" style="width: ${percent}%"></div>
      </div>
      <div class="model-job-details">
        <p>${escapeText(item.message || "")}</p>
        <p>${escapeText(metrics.join(" · "))}</p>
      </div>
      ${item.error ? `<p class="model-job-error">${escapeText(item.error)}</p>` : ""}
    </article>
  `;
}

function renderCustomModels(state) {
  modelLocations = state.locations || [];
  const queue = state.queue || [];
  const downloaded = state.downloaded || [];
  const activeCount = queue.filter((item) => ["queued", "downloading"].includes(item.status)).length;

  elements.customQueueState.textContent = `${activeCount} queued`;
  elements.modelQueueList.innerHTML = queue.map(modelJobMarkup).join("");
  elements.downloadedModelState.textContent = `${downloaded.length} ${downloaded.length === 1 ? "model" : "models"}`;
  elements.downloadedModelList.innerHTML = downloaded.length
    ? downloaded.map(modelJobMarkup).join("")
    : '<p class="empty-state">Completed downloads will appear here.</p>';

  return activeCount > 0;
}

async function loadCustomModels() {
  const state = await fetchJson("/api/custom-models");
  const hasActiveDownloads = renderCustomModels(state);
  if (!modelDrafts.length) renderDrafts();
  return hasActiveDownloads;
}

function beginCustomPolling() {
  window.clearInterval(customPollTimer);
  customPollTimer = window.setInterval(async () => {
    try {
      const hasActiveDownloads = await loadCustomModels();
      if (!hasActiveDownloads) window.clearInterval(customPollTimer);
    } catch {
      // Preserve the current queue display during a short proxy interruption.
    }
  }, 700);
}

function createNodeDraft() {
  nodeDraftSequence += 1;
  return {
    id: `node-draft-${nodeDraftSequence}`,
    url: "",
  };
}

function ensureTrailingNodeDraft() {
  const last = nodeDrafts.at(-1);
  if (!last || last.url) {
    const draft = createNodeDraft();
    nodeDrafts.push(draft);
    elements.nodeDraftList.append(createNodeDraftRow(draft));
  }
}

function createNodeDraftRow(draft) {
  const row = document.createElement("div");
  row.className = "node-draft-row";
  row.dataset.nodeDraftId = draft.id;
  row.innerHTML = `
    <label class="model-field">
      <span class="sr-only">GitHub repository link</span>
      <input
        class="model-input node-url-input"
        type="url"
        placeholder="GitHub repository link"
        autocomplete="off"
      />
    </label>
    <button class="button button-primary download-model-button" type="button" disabled>Install</button>
    <p class="draft-error" hidden></p>
  `;

  const urlInput = row.querySelector(".node-url-input");
  const installButton = row.querySelector(".download-model-button");
  const error = row.querySelector(".draft-error");
  urlInput.value = draft.url;

  urlInput.addEventListener("input", () => {
    draft.url = urlInput.value.trim();
    installButton.disabled = !draft.url;
    error.hidden = true;
    ensureTrailingNodeDraft();
  });

  installButton.addEventListener("click", async () => {
    installButton.disabled = true;
    error.hidden = true;
    try {
      await fetchJson("/api/custom-nodes", {
        method: "POST",
        body: JSON.stringify({url: draft.url}),
      });
      nodeDrafts = nodeDrafts.filter((item) => item.id !== draft.id);
      row.remove();
      ensureTrailingNodeDraft();
      await loadCustomNodes();
      beginCustomNodePolling();
    } catch (requestError) {
      error.textContent = requestError.message;
      error.hidden = false;
      installButton.disabled = false;
    }
  });

  return row;
}

function renderNodeDrafts() {
  elements.nodeDraftList.innerHTML = "";
  if (!nodeDrafts.length) nodeDrafts.push(createNodeDraft());
  nodeDrafts.forEach((draft) => elements.nodeDraftList.append(createNodeDraftRow(draft)));
  ensureTrailingNodeDraft();
}

function customNodeMarkup(item) {
  const percent = Math.max(0, Math.min(100, Number(item.percent || 0)));
  const path = `custom_nodes/${item.name}`;
  return `
    <article class="model-job">
      <div class="model-job-topline">
        <div class="model-job-name">
          <strong title="${escapeText(item.name)}">${escapeText(item.name)}</strong>
          <span title="${escapeText(path)}">${escapeText(path)} · ${escapeText(item.source_host)}</span>
        </div>
        <span class="model-status is-${escapeText(item.status)}">${escapeText(modelStatusLabel(item.status))}</span>
      </div>
      <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}">
        <div class="progress-fill" style="width: ${percent}%"></div>
      </div>
      <div class="model-job-details">
        <p>${escapeText(item.message || "")}</p>
        <p>${item.restart_required ? "RESTART REQUIRED" : ""}</p>
      </div>
      ${item.error ? `<p class="model-job-error">${escapeText(item.error)}</p>` : ""}
    </article>
  `;
}

function renderCustomNodes(state) {
  const queue = state.queue || [];
  const installed = state.downloaded || [];
  const activeCount = queue.filter((item) => ["queued", "cloning", "installing"].includes(item.status)).length;

  elements.customNodeQueueState.textContent = `${activeCount} queued`;
  elements.nodeQueueList.innerHTML = queue.map(customNodeMarkup).join("");
  elements.installedNodeState.textContent = `${installed.length} ${installed.length === 1 ? "node" : "nodes"}`;
  elements.installedNodeList.innerHTML = installed.length
    ? installed.map(customNodeMarkup).join("")
    : '<p class="empty-state">Completed custom nodes will appear here.</p>';
  const needsRestart = installed.some((item) => item.restart_required);
  elements.customNodeRestart.hidden = !needsRestart || activeCount > 0;
  return activeCount > 0;
}

async function loadCustomNodes() {
  const state = await fetchJson("/api/custom-nodes");
  const hasActiveInstalls = renderCustomNodes(state);
  if (!nodeDrafts.length) renderNodeDrafts();
  return hasActiveInstalls;
}

function beginCustomNodePolling() {
  window.clearInterval(customNodePollTimer);
  customNodePollTimer = window.setInterval(async () => {
    try {
      const hasActiveInstalls = await loadCustomNodes();
      if (!hasActiveInstalls) window.clearInterval(customNodePollTimer);
    } catch {
      // Preserve the current queue display during a short proxy interruption.
    }
  }, 700);
}

function visibleOutputs() {
  return outputFilter === "all"
    ? outputs
    : outputs.filter((item) => item.kind === outputFilter);
}

function outputUrl(endpoint, item, extra = "") {
  return `/api/outputs/${endpoint}?path=${encodeURIComponent(item.path)}${extra}`;
}

function formatOutputTime(seconds) {
  const date = new Date(seconds * 1000);
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderOutputActions() {
  const shown = visibleOutputs();
  const count = selectedOutputs.size;
  elements.outputsClear.hidden = count === 0;
  elements.outputsDownload.disabled = shown.length === 0 && count === 0;
  elements.outputsDownload.textContent = count
    ? `Download selected (${count})`
    : `Download all${shown.length ? ` (${shown.length})` : ""}`;
}

function renderOutputs() {
  const shown = visibleOutputs();
  elements.outputFilters.forEach((chip) => {
    chip.classList.toggle("is-active", chip.dataset.outputFilter === outputFilter);
  });
  const total = formatBytes(shown.reduce((sum, item) => sum + item.size_bytes, 0));
  elements.outputsState.textContent = `${shown.length} ${
    shown.length === 1 ? "file" : "files"
  }${total ? ` · ${total}` : ""}`;

  if (!shown.length) {
    elements.outputsGrid.innerHTML = `<p class="empty-state">${
      outputs.length
        ? "Nothing of this kind yet."
        : "Nothing generated yet. Finished images and videos will appear here."
    }</p>`;
    renderOutputActions();
    return;
  }

  elements.outputsGrid.innerHTML = shown
    .map((item) => {
      const selected = selectedOutputs.has(item.path);
      const thumb =
        item.kind === "video"
          ? `<video class="output-thumb" src="${outputUrl("file", item)}#t=0.1" preload="metadata" muted playsinline></video>`
          : `<img class="output-thumb" src="${outputUrl("preview", item, `&v=${item.modified}`)}" alt="" loading="lazy" decoding="async" />`;
      return `
        <div
          class="output-card${selected ? " is-selected" : ""}"
          role="checkbox"
          tabindex="0"
          aria-checked="${selected}"
          aria-label="${escapeText(item.name)}"
          data-output-path="${escapeText(item.path)}"
        >
          ${thumb}
          <span class="output-check" aria-hidden="true">${selected ? "&#10003;" : ""}</span>
          ${item.kind === "video" ? '<span class="output-kind">Video</span>' : ""}
          <div class="output-meta">
            <span class="output-text">
              <span class="output-name" title="${escapeText(item.path)}">${escapeText(item.name)}</span>
              <span class="output-detail">${escapeText(
                `${formatBytes(item.size_bytes)} · ${formatOutputTime(item.modified)}`,
              )}</span>
            </span>
            <a
              class="output-save"
              href="${outputUrl("file", item, "&download=1")}"
              download
              aria-label="Download ${escapeText(item.name)}"
              title="Download"
            >&darr;</a>
          </div>
        </div>
      `;
    })
    .join("");

  elements.outputsGrid.querySelectorAll("[data-output-path]").forEach((card) => {
    const toggle = () => {
      const path = card.dataset.outputPath;
      if (selectedOutputs.has(path)) selectedOutputs.delete(path);
      else selectedOutputs.add(path);
      renderOutputs();
    };
    card.addEventListener("click", (event) => {
      if (event.target.closest(".output-save")) return;
      toggle();
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        toggle();
      }
    });
  });
  renderOutputActions();
}

async function loadOutputs() {
  elements.outputsRefresh.disabled = true;
  try {
    const data = await fetchJson("/api/outputs");
    outputs = data.outputs || [];
    // Forget selections for files that are gone, so the count never lies.
    const present = new Set(outputs.map((item) => item.path));
    [...selectedOutputs].forEach((path) => {
      if (!present.has(path)) selectedOutputs.delete(path);
    });
    renderOutputs();
  } catch (error) {
    elements.outputsState.textContent = "Outputs unavailable";
    elements.outputsGrid.innerHTML = `<p class="empty-state">${escapeText(error.message)}</p>`;
  } finally {
    elements.outputsRefresh.disabled = false;
  }
}

function downloadOutputs() {
  const paths = selectedOutputs.size
    ? [...selectedOutputs]
    : visibleOutputs().map((item) => item.path);
  if (!paths.length) return;
  if (paths.length === 1) {
    // One file needs no zip.
    const link = document.createElement("a");
    link.href = outputUrl("file", { path: paths[0] }, "&download=1");
    link.download = "";
    link.click();
    return;
  }
  elements.outputsZipPaths.value = JSON.stringify(paths);
  elements.outputsZipForm.submit();
  elements.outputsDownload.textContent = "Preparing zip...";
  setTimeout(renderOutputActions, 4000);
}

elements.navLinks.forEach((link) => {
  link.addEventListener("click", () => selectView(link.dataset.viewTarget));
});

elements.cancel.addEventListener("click", async () => {
  elements.cancel.disabled = true;
  try {
    const status = await fetchJson("/api/cancel", { method: "POST" });
    updatePanel(status);
  } finally {
    elements.cancel.disabled = false;
  }
});

elements.restart.addEventListener("click", restartComfyUI);

elements.debugButton.addEventListener("click", async () => {
  elements.debugButton.disabled = true;
  try {
    const response = await fetch("/api/diagnostics/report");
    elements.debugReportText.textContent = await response.text();
  } catch (error) {
    elements.debugReportText.textContent = `Could not read the report: ${error}`;
  }
  elements.debugReport.hidden = false;
  elements.debugButton.disabled = false;
});

// navigator, Blob and URL are all looked up inside the handlers and never at module
// scope. The test sandbox provides none of them, so a top-level reference would throw on
// load and take every harness test with it - and navigator.clipboard is also undefined on
// a plain http:// origin, which is not hypothetical: port-forwarding to
// http://localhost:3000 is how you would try this locally.
elements.debugCopy.addEventListener("click", async () => {
  const text = elements.debugReportText.textContent || "";
  const clipboard =
    typeof navigator !== "undefined" && navigator.clipboard
      ? navigator.clipboard
      : null;
  if (clipboard) {
    try {
      await clipboard.writeText(text);
      elements.debugCopy.textContent = "Copied";
      setTimeout(() => (elements.debugCopy.textContent = "Copy"), 2000);
      return;
    } catch (error) {
      // Falls through to selecting the text, below.
    }
  }
  // No clipboard API, or it refused. Select the report so Ctrl-C still works, which is
  // the whole job - never throw and leave the button looking broken.
  if (typeof window !== "undefined" && window.getSelection && document.createRange) {
    const range = document.createRange();
    range.selectNodeContents(elements.debugReportText);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  elements.debugCopy.textContent = "Press Ctrl-C";
  setTimeout(() => (elements.debugCopy.textContent = "Copy"), 4000);
});

elements.debugDownload.addEventListener("click", () => {
  const text = elements.debugReportText.textContent || "";
  if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    // Nothing to fall back to that is better than what is already on screen.
    elements.debugDownload.textContent = "Select and copy instead";
    setTimeout(() => (elements.debugDownload.textContent = "Download"), 4000);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "1vision-install-report.txt";
  link.click();
  URL.revokeObjectURL(url);
});
elements.customNodeRestart.addEventListener("click", restartComfyUI);
elements.outputFilters.forEach((chip) => {
  chip.addEventListener("click", () => {
    outputFilter = chip.dataset.outputFilter;
    renderOutputs();
  });
});
elements.outputsRefresh.addEventListener("click", loadOutputs);
elements.outputsClear.addEventListener("click", () => {
  selectedOutputs.clear();
  renderOutputs();
});
elements.outputsDownload.addEventListener("click", downloadOutputs);

async function initialise() {
  const requestedView = window.location.hash.replace("#", "");
  const initialView = VIEW_NAMES.includes(requestedView) ? requestedView : "workflows";
  selectView(initialView, false);
  await loadCatalog();
  try {
    if (await loadCustomModels()) beginCustomPolling();
  } catch {
    renderDrafts();
    elements.customQueueState.textContent = "Queue unavailable";
  }
  try {
    if (await loadCustomNodes()) beginCustomNodePolling();
  } catch {
    renderNodeDrafts();
    elements.customNodeQueueState.textContent = "Queue unavailable";
  }

  try {
    const status = await fetchJson("/api/status");
    if (status.status !== "idle") {
      activeWorkflowId = status.workflow_id;
      updatePanel(status);
      if (runningStates.has(status.status)) beginPolling();
    }
  } catch {
    // Catalog errors already provide a useful first-load message.
  }

  try {
    const restartState = await fetchJson("/api/comfy-restart");
    if (restartState.status === "restarting") {
      setRestartButtonsBusy(true);
      beginComfyRestartPolling();
    }
  } catch {
    // Restart controls remain available when the status endpoint is briefly unavailable.
  }

}

initialise();
