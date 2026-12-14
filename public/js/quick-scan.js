/* ============================================================
   quick-scan.js — Quick Scan page logic
   Upload → Scan → Show results (no save)
   ============================================================ */
const API = '/api';

// DOM refs
const dropZone       = document.getElementById('dropZone');
const fileInput      = document.getElementById('fileInput');
const filePreview    = document.getElementById('filePreview');
const fileName       = document.getElementById('fileName');
const removeFile     = document.getElementById('removeFile');
const btnScan        = document.getElementById('btnScan');
const uploadSection  = document.getElementById('uploadSection');
const scanProgress   = document.getElementById('scanProgress');
const scanResults    = document.getElementById('scanResults');
const scanStatusText = document.getElementById('scanStatusText');
const scanSubtext    = document.getElementById('scanSubtext');
const btnScanAgain   = document.getElementById('btnScanAgain');
const qsDocPaper     = document.getElementById('qsDocPaper');

let selectedFile = null;
let currentQuickScanData = null;
let quickScansRemaining = null;

function scaleAiConfidence(score) {
  const numericScore = Number(score || 0);
  const scaled = numericScore <= 10 ? numericScore : numericScore * 0.1;
  return parseFloat(Math.max(0, Math.min(scaled, 10)).toFixed(1));
}

function authHeaders() {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function loadQuickScanUsage() {
  const usageNote = document.getElementById('qsUsageNote');
  if (!usageNote) return;
  try {
    const res = await fetch(`${API}/quick-scan-usage`, { headers: authHeaders() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Unable to load usage');
    const usage = data.usage || {};
    quickScansRemaining = usage.remaining_count;
    usageNote.innerHTML = `<i class="fas fa-calendar-check"></i> ${usage.remaining_count ?? 'Unlimited'} of ${usage.maximum_allowed || 'unlimited'} weekly scans remaining`;
    usageNote.classList.toggle('is-depleted', usage.maximum_allowed > 0 && usage.remaining_count <= 0);
  } catch {
    usageNote.innerHTML = '<i class="fas fa-circle-info"></i> Weekly scan allowance: 3 documents';
  }
}

loadQuickScanUsage();

// ── File handling ────────────────────────────────────────────
dropZone.addEventListener('click', () => fileInput.click());

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  if (e.dataTransfer.files.length > 0) setFile(e.dataTransfer.files[0]);
});

fileInput.addEventListener('change', () => {
  if (fileInput.files.length > 0) setFile(fileInput.files[0]);
});

removeFile.addEventListener('click', () => {
  selectedFile = null;
  fileInput.value = '';
  filePreview.classList.add('hidden');
  dropZone.classList.remove('hidden');
  btnScan.disabled = true;
});

function setFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['pdf', 'docx', 'txt'].includes(ext)) {
    alert('Only PDF, DOCX, and TXT files are allowed.');
    return;
  }
  if (file.size > 20 * 1024 * 1024) {
    alert('File size must be under 20 MB.');
    return;
  }
  selectedFile = file;
  fileName.textContent = file.name;
  filePreview.classList.remove('hidden');
  dropZone.classList.add('hidden');
  btnScan.disabled = quickScansRemaining === 0;
}

// ── Scan ─────────────────────────────────────────────────────
btnScan.addEventListener('click', runQuickScan);
btnScanAgain.addEventListener('click', () => {
  scanResults.classList.add('hidden');
  uploadSection.classList.remove('hidden');
  selectedFile = null;
  fileInput.value = '';
  filePreview.classList.add('hidden');
  dropZone.classList.remove('hidden');
  btnScan.disabled = true;
});

function updateScanProgress(percent, stageLabel) {
  const fill = document.getElementById('scanProgressFill');
  const label = document.getElementById('scanProgressLabel');
  const stage = document.getElementById('scanProgressStage');
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  if (label) label.textContent = `${Math.round(percent)}%`;
  if (stage) stage.textContent = stageLabel || 'Processing';
}

async function runQuickScan() {
  if (!selectedFile) return;

  const useAI = document.getElementById('chkAI').checked;
  const useInternet = document.getElementById('chkInternet').checked;

  uploadSection.classList.add('hidden');
  scanProgress.classList.remove('hidden');
  scanResults.classList.add('hidden');

  document.querySelectorAll('.qs-pstep').forEach(el => { el.classList.remove('active','done','queued'); });
  setStep(1);
  updateScanProgress(8, 'Preparing');

  if (useAI) {
    const aiStep = document.getElementById('pstep3');
    if (aiStep) aiStep.classList.add('queued');
  }
  if (useInternet) {
    const webStep = document.getElementById('pstep4');
    if (webStep) webStep.classList.add('queued');
  }

  updateStatus('Extracting text from document…', 'Parsing file content');

  const formData = new FormData();
  formData.append('file', selectedFile);

  try {
    setStep(2);
    updateScanProgress(30, 'Extracting');
    updateStatus('Analyzing your document…', 'Running TF-IDF & Cosine Similarity against repository');

    const res = await fetch(`${API}/quick-scan`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData
    });

    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = { error: raw && raw.startsWith('<!DOCTYPE')
        ? `Server returned HTML error (HTTP ${res.status}).`
        : `Unexpected server response (HTTP ${res.status}).` };
    }
    if (!res.ok) throw new Error(data.error || `Scan failed (HTTP ${res.status})`);

    if (data.usage) {
      quickScansRemaining = data.usage.remaining_count;
      const usageNote = document.getElementById('qsUsageNote');
      if (usageNote) usageNote.innerHTML = `<i class="fas fa-calendar-check"></i> ${data.usage.remaining_count ?? 'Unlimited'} weekly scans remaining`;
    }

    updateScanProgress(68, 'Comparing');
    const step2 = document.getElementById('pstep2');
    if (step2) { step2.classList.remove('active', 'queued'); step2.classList.add('done'); }

    currentQuickScanData = data;

    if (useAI || useInternet) {
      renderResults(currentQuickScanData);
      await runOptionalQuickScanChecks(useAI, useInternet);
    } else {
      scanProgress.classList.add('hidden');
      renderResults(currentQuickScanData);
    }

  } catch (err) {
    scanProgress.classList.add('hidden');
    uploadSection.classList.remove('hidden');
    alert(err.message);
    loadQuickScanUsage();
  }
}

async function runOptionalQuickScanChecks(useAI, useInternet) {
  const paragraphs = currentQuickScanData?.local_check?.analysis_paragraphs || currentQuickScanData?.local_check?.all_paragraphs || [];
  if (paragraphs.length === 0) {
    scanProgress.classList.add('hidden');
    renderResults(currentQuickScanData);
    return;
  }

  if (useAI) {
    const aiSection = document.getElementById('aiSection');
    aiSection.classList.remove('hidden');
    document.getElementById('aiResultContent').innerHTML = '<p class="text-muted"><i class="fas fa-spinner fa-spin"></i> Running AI semantic analysis...</p>';
    const aiStep = document.getElementById('pstep3');
    if (aiStep) { aiStep.classList.remove('queued'); aiStep.classList.add('active'); }
    updateScanProgress(82, 'AI Analysis');

    try {
      const res = await fetch(`${API}/quick-scan-ai`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ paragraphs })
      });
      const raw = await res.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = { error: `Unexpected server response (HTTP ${res.status})` }; }
      if (!res.ok) throw new Error(data.error || 'AI analysis failed');
      currentQuickScanData.ai_check = data.ai_check || null;
      renderResults(currentQuickScanData);
      if (aiStep) { aiStep.classList.remove('active'); aiStep.classList.add('done'); }
    } catch (err) {
      currentQuickScanData.ai_check = { error: err.message };
      renderResults(currentQuickScanData);
      if (aiStep) aiStep.classList.remove('active');
    }
  }

  if (useInternet) {
    const internetSection = document.getElementById('internetSection');
    internetSection.classList.remove('hidden');
    document.getElementById('internetResultList').innerHTML = '<p class="text-muted"><i class="fas fa-spinner fa-spin"></i> Searching internet sources...</p>';
    const webStep = document.getElementById('pstep4');
    if (webStep) { webStep.classList.remove('queued'); webStep.classList.add('active'); }
    updateScanProgress(92, 'Web Search');

    try {
      const res = await fetch(`${API}/quick-scan-internet`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ paragraphs })
      });
      const raw = await res.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch { data = { error: `Unexpected server response (HTTP ${res.status})` }; }
      if (!res.ok) throw new Error(data.error || 'Internet search failed');
      currentQuickScanData.internet_check = data.internet_check || { matches: [], total_found: 0 };
      renderResults(currentQuickScanData);
      if (webStep) { webStep.classList.remove('active'); webStep.classList.add('done'); }
    } catch (err) {
      currentQuickScanData.internet_check = { matches: [], total_found: 0, error: err.message };
      renderResults(currentQuickScanData);
      if (webStep) webStep.classList.remove('active');
    }
  }

  updateScanProgress(100, 'Completed');
  scanProgress.classList.add('hidden');
}

function setStep(n) {
  for (let i = 1; i < n; i++) {
    const el = document.getElementById('pstep' + i);
    if (el) { el.classList.remove('active'); el.classList.add('done'); }
  }
  const cur = document.getElementById('pstep' + n);
  if (cur) { cur.classList.add('active'); cur.classList.remove('done'); }
}

function updateStatus(title, sub) {
  scanStatusText.textContent = title;
  scanSubtext.textContent = sub;
}

// ── Render Results ───────────────────────────────────────────
function renderResults(data) {
  scanResults.classList.remove('hidden');

  // Risk gauge uses combined signals, not only local TF-IDF similarity.
  const localScore = Number(data.overall_score || 0);
  const ai = data.ai_check;
  const internet = data.internet_check || {};
  const aiScore = ai && !ai.error ? scaleAiConfidence(ai.plagiarismPercentage || 0) : 0;
  const webScores = (internet.matches || []).map(m => Number(m.similarity_score || 0));
  const internetScore = webScores.length > 0 ? Math.max(...webScores) : 0;
  const score = Math.max(localScore, aiScore, internetScore);

  // Score gauge
  const circumference = 251.2;
  const half = circumference / 2;
  const offset = half - (score / 100) * half;
  const gaugeFill = document.getElementById('scanGaugeFill');
  gaugeFill.style.strokeDashoffset = offset;

  if (score >= 70) {
    gaugeFill.style.stroke = 'var(--red)';
    document.getElementById('scanRiskBadge').textContent = 'High Risk';
    document.getElementById('scanRiskBadge').className = 'risk-badge risk-high';
  } else if (score >= 40) {
    gaugeFill.style.stroke = 'var(--yellow)';
    document.getElementById('scanRiskBadge').textContent = 'Medium Risk';
    document.getElementById('scanRiskBadge').className = 'risk-badge risk-medium';
  } else {
    gaugeFill.style.stroke = 'var(--green)';
    document.getElementById('scanRiskBadge').textContent = 'Low Risk';
    document.getElementById('scanRiskBadge').className = 'risk-badge risk-low';
  }
  document.getElementById('scanScoreNum').textContent = score + '%';
  document.getElementById('scanFileName').textContent = data.filename || 'Document';
  const gaugeSub = document.querySelector('.scan-gauge-sub');
  if (gaugeSub) gaugeSub.textContent = 'Risk';

  // Pills
  const local = data.local_check || {};
  const pills = document.getElementById('scanPills');
  pills.innerHTML = `
    <span class="pill"><i class="fas fa-database"></i> ${(local.document_matches || []).length} similar docs</span>
    <span class="pill"><i class="fas fa-paragraph"></i> ${local.flagged_paragraphs || 0}/${local.total_paragraphs || 0} paragraphs flagged</span>
    ${ai && !ai.error ? `<span class="pill" style="color:#e74c3c;"><i class="fas fa-robot"></i> AI: ${scaleAiConfidence(ai.plagiarismPercentage || 0)}%</span>` : ''}
    ${ai && ai.error ? `<span class="pill" style="color:var(--red);border-color:var(--red);"><i class="fas fa-triangle-exclamation"></i> AI Error: ${esc(ai.error)}</span>` : ''}
    ${(internet.matches || []).length > 0 ? `<span class="pill" style="color:#74b9ff;"><i class="fas fa-globe"></i> ${internet.total_found} web sources</span>` : ''}
    <span class="pill" style="color:${localScore >= 70 ? 'var(--red)' : localScore >= 40 ? 'var(--yellow)' : 'var(--green)'};">
      ${localScore}% local similarity
    </span>
    <span class="pill" style="color:${score >= 70 ? 'var(--red)' : score >= 40 ? 'var(--yellow)' : 'var(--green)'};">
      ${score}% overall risk
    </span>
  `;

  // Local document matches
  renderLocalMatches(local.document_matches || []);

  // Paragraph matches
  renderParagraphMatches(local.paragraph_matches || []);

  // Document-style highlight view
  renderDocumentStyleView(local, ai, internet);

  // AI
  if (ai && !ai.error) {
    document.getElementById('aiSection').classList.remove('hidden');
    renderAIResults(ai);
  } else if (ai && ai.error) {
    document.getElementById('aiSection').classList.remove('hidden');
    document.getElementById('aiResultContent').innerHTML = `<p class="text-danger"><i class="fas fa-triangle-exclamation"></i> AI analysis failed: ${esc(ai.error)}</p>`;
  }

  // Internet
  if ((internet.matches || []).length > 0) {
    document.getElementById('internetSection').classList.remove('hidden');
    renderInternetResults(internet.matches);
  }
}

function renderLocalMatches(matches) {
  const el = document.getElementById('localMatchList');
  if (matches.length === 0) {
    el.innerHTML = `<p class="text-muted"><i class="fas fa-circle-check" style="color:var(--green);"></i> No similar documents found in repository.</p>`;
    return;
  }
  el.innerHTML = matches.map(m => {
    const sc = m.similarity_score;
    const cls = sc >= 70 ? 'high' : sc >= 40 ? 'medium' : 'low';
    const col = sc >= 70 ? 'var(--red)' : sc >= 40 ? 'var(--yellow)' : 'var(--green)';
    return `
      <div class="match-item">
        <div class="match-score-bar-wrap">
          <span class="match-title">${esc(m.title)}</span>
          <div class="bar-track"><div class="bar-fill ${cls}" style="width:${Math.min(sc,100)}%"></div></div>
        </div>
        <span class="match-score-badge" style="color:${col};">${sc.toFixed(1)}%</span>
      </div>`;
  }).join('');
}

function renderParagraphMatches(matches) {
  const el = document.getElementById('paraMatchList');
  if (matches.length === 0) {
    el.innerHTML = `<p class="text-muted"><i class="fas fa-circle-check" style="color:var(--green);"></i> No flagged paragraphs.</p>`;
    return;
  }
  el.innerHTML = matches.map((m, i) => {
    const sc = m.matched_score;
    const cls = sc >= 70 ? 'high' : sc >= 40 ? 'medium' : 'low';
    const col = sc >= 70 ? 'var(--red)' : sc >= 40 ? 'var(--yellow)' : 'var(--green)';
    return `
      <div class="scan-para-match">
        <div class="scan-para-header">
          <span class="scan-para-num">¶${m.paragraph_index + 1}</span>
          <span class="scan-para-score" style="color:${col};">${sc.toFixed(1)}% match</span>
        </div>
        <div class="scan-para-text">${esc(m.paragraph_text.slice(0, 300))}${m.paragraph_text.length > 300 ? '…' : ''}</div>
        <div class="scan-para-source">
          <i class="fas fa-arrow-right"></i>
          <strong>Matches:</strong> "${esc(m.matched_title)}"
          <br><em style="color:rgba(255,255,255,.5);font-size:.8rem;">"${esc((m.matched_text || '').slice(0, 200))}${(m.matched_text || '').length > 200 ? '…' : ''}"</em>
        </div>
      </div>`;
  }).join('');
}

function renderAIResults(ai) {
  const el = document.getElementById('aiResultContent');
  const flagged = ai.flaggedParagraphs || [];
  const pct = scaleAiConfidence(ai.plagiarismPercentage || 0);
  const col = pct >= 70 ? 'var(--red)' : pct >= 40 ? 'var(--yellow)' : 'var(--green)';

  let html = `
    <div class="scan-ai-summary">
      <div class="scan-ai-score" style="color:${col};">${pct}%</div>
      <div>
        <strong>AI Plagiarism Estimate</strong>
        <p class="text-muted" style="font-size:.85rem;">${esc(ai.explanation || '')}</p>
      </div>
    </div>`;

  if (flagged.length > 0) {
    html += `<div class="scan-ai-flags">`;
    for (const f of flagged) {
      html += `
        <div class="scan-ai-flag-item">
          <span class="scan-ai-flag-badge">${scaleAiConfidence(f.score || f.confidence || 0)}%</span>
          <div>
            <p style="margin:0;">${esc((f.text || '').slice(0, 200))}${(f.text || '').length > 200 ? '…' : ''}</p>
            <p class="text-muted" style="font-size:.8rem;margin:.25rem 0 0;"><strong>${esc(f.risk || '')}</strong> — ${esc(f.reason || '')}</p>
          </div>
        </div>`;
    }
    html += `</div>`;
  }

  if (ai.suggestions) {
    html += `<div class="scan-ai-suggestion"><i class="fas fa-lightbulb"></i> ${esc(ai.suggestions)}</div>`;
  }

  el.innerHTML = html;
}

function renderInternetResults(matches) {
  const el = document.getElementById('internetResultList');
  if (matches.length === 0) { el.innerHTML = ''; return; }

  el.innerHTML = matches.map(m => {
    const sc = m.similarity_score || 0;
    const col = sc >= 70 ? 'var(--red)' : sc >= 40 ? 'var(--yellow)' : 'var(--green)';
    let parsed = {};
    try { parsed = JSON.parse(m.matched_paragraph || '{}'); } catch {}

    const url = parsed.source_url || '';
    const domain = parsed.source_domain || '';
    const snippet = parsed.matched_text || '';
    const allSources = parsed.all_sources || [];
    const paraText = parsed.new_paragraph || '';

    return `
      <div class="scan-internet-card">
        <div class="scan-internet-header">
          <span class="scan-internet-score" style="color:${col};">${sc.toFixed(1)}%</span>
          <div style="flex:1;">
            ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener" class="scan-internet-url"><i class="fas fa-external-link-alt"></i> ${esc(domain || url)}</a>` : ''}
            ${allSources.length > 1 ? `<div class="scan-internet-sources">${allSources.map(s => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.domain)}</a>`).join(' · ')}</div>` : ''}
          </div>
        </div>
        ${paraText ? `<div class="scan-internet-para"><i class="fas fa-quote-left"></i> ${esc(paraText.slice(0, 200))}…</div>` : ''}
        ${snippet ? `<div class="scan-internet-snippet"><strong>Web match:</strong> "${esc(snippet.slice(0, 250))}"</div>` : ''}
      </div>`;
  }).join('');
}

function renderDocumentStyleView(local, ai, internet) {
  const paragraphs = Array.isArray(local.analysis_paragraphs) ? local.analysis_paragraphs : (Array.isArray(local.all_paragraphs) ? local.all_paragraphs : []);
  if (!qsDocPaper) return;

  if (paragraphs.length === 0) {
    qsDocPaper.innerHTML = `<p style="color:#666;text-align:center;padding:2rem;"><i class="fas fa-circle-info"></i> No extracted document text available for inline view.</p>`;
    return;
  }

  const localMap = new Map();
  const normalizeParagraphText = (text) => String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const paragraphIndexByText = new Map();
  paragraphs.forEach((paragraph, index) => {
    const normalized = normalizeParagraphText(paragraph).slice(0, 180);
    if (normalized && !paragraphIndexByText.has(normalized)) {
      paragraphIndexByText.set(normalized, index);
    }
  });

  for (const m of (local.paragraph_matches || [])) {
    const idx = Number(m.paragraph_index);
    if (!Number.isFinite(idx)) continue;
    const old = localMap.get(idx);
    if (!old || (m.matched_score || 0) > old.score) {
      localMap.set(idx, {
        score: m.matched_score || 0,
        title: m.matched_title || 'Unknown',
        matchedText: m.matched_text || m.paragraph_text || ''
      });
    }
  }

  const aiMap = new Map();
  for (const f of (ai?.flaggedParagraphs || [])) {
    let idx = Number(f.paragraph_index);
    if (!Number.isFinite(idx)) {
      const normalizedText = normalizeParagraphText(f.text).slice(0, 180);
      idx = paragraphIndexByText.has(normalizedText) ? paragraphIndexByText.get(normalizedText) : -1;
    }
    if (!Number.isFinite(idx) || idx < 0 || idx >= paragraphs.length) {
      const normalizedText = normalizeParagraphText(f.text).slice(0, 120);
      if (normalizedText) {
        idx = paragraphs.findIndex(p => normalizeParagraphText(p).includes(normalizedText) || normalizedText.includes(normalizeParagraphText(p).slice(0, 120)));
      }
    }
    if (!Number.isFinite(idx) || idx < 0) continue;
    aiMap.set(idx, {
      score: f.score || (f.risk === 'high' ? 80 : f.risk === 'medium' ? 50 : 20),
      risk: f.risk || 'low',
      reason: f.reason || 'AI flagged this paragraph.'
    });
  }

  const internetMap = new Map();
  for (const m of (internet.matches || [])) {
    let idx = Number(m.paragraph_index);
    if (!Number.isFinite(idx) || idx < 0 || idx >= paragraphs.length) {
      const normalizedText = normalizeParagraphText(m.paragraph_text).slice(0, 120);
      if (normalizedText) {
        idx = paragraphs.findIndex(p => normalizeParagraphText(p).includes(normalizedText) || normalizedText.includes(normalizeParagraphText(p).slice(0, 120)));
      }
    }
    if (!Number.isFinite(idx) || idx < 0) continue;
    const old = internetMap.get(idx);
    const score = m.similarity_score || 0;
    if (!old || score > old.score) {
      internetMap.set(idx, {
        score,
        domain: m.source_domain || '',
        url: m.source_url || ''
      });
    }
  }

  let html = '';
  for (let i = 0; i < paragraphs.length; i++) {
    const text = String(paragraphs[i] || '').trim();
    if (!text) continue;

    const localHit = localMap.get(i);
    const aiHit = aiMap.get(i);
    const webHit = internetMap.get(i);

    let cls = 'paper-paragraph';
    if (localHit) cls += ' match-local';
    if (aiHit) cls += ' match-ai';
    if (webHit) cls += ' match-internet';
    if (!localHit && !aiHit && !webHit) cls += ' original';

    let badges = '';
    if (localHit) badges += `<span class="paper-para-badge badge-local">${(localHit.score || 0).toFixed(1)}% Local</span>`;
    if (aiHit) badges += `<span class="paper-para-badge badge-ai">${Math.round(aiHit.score || 0)}% AI</span>`;
    if (webHit) badges += `<span class="paper-para-badge badge-internet">${(webHit.score || 0).toFixed(1)}% Web</span>`;

    let sourceInfo = '';
    if (localHit) {
      sourceInfo += `<div class="paper-source-info source-local"><strong><i class="fas fa-database"></i> Local Match:</strong> ${esc(localHit.title)} (${(localHit.score || 0).toFixed(1)}%)</div>`;
    }
    if (aiHit) {
      sourceInfo += `<div class="paper-source-info source-ai"><strong><i class="fas fa-robot"></i> AI Flag:</strong> ${esc(aiHit.risk)} risk — ${esc(aiHit.reason)}</div>`;
    }
    if (webHit) {
      const webSource = webHit.url
        ? `<a href="${esc(webHit.url)}" target="_blank" rel="noopener">${esc(webHit.domain || webHit.url)}</a>`
        : esc(webHit.domain || 'Web source');
      sourceInfo += `<div class="paper-source-info source-internet"><strong><i class="fas fa-globe"></i> Internet Match:</strong> ${(webHit.score || 0).toFixed(1)}% from ${webSource}</div>`;
    }

    const highlightedText = localHit && localHit.matchedText
      ? highlightMatchedSnippet(text, localHit.matchedText, 'scan-inline-local')
      : (aiHit && aiHit.reason ? highlightMatchedSnippet(text, String(aiHit.reason || ''), 'scan-inline-ai') : esc(text).replace(/\n/g, '<br>'));

    html += `<div class="${cls}">${highlightedText}${badges}</div>${sourceInfo}`;
  }

  qsDocPaper.innerHTML = html || `<p style="color:#666;text-align:center;padding:2rem;"><i class="fas fa-circle-info"></i> No paragraph content to display.</p>`;
}

function highlightMatchedSnippet(text, matchText, clsName) {
  const sourceText = String(text || '');
  const match = String(matchText || '').trim();
  if (!match) return esc(sourceText).replace(/\n/g, '<br>');

  const safeText = esc(sourceText).replace(/\n/g, '<br>');
  const safeMatch = esc(match);
  const regex = new RegExp(escapeRegExp(safeMatch), 'gi');
  return safeText.replace(regex, (value) => `<span class="scan-inline-highlight ${clsName}">${value}</span>`);
}

function escapeRegExp(string) {
  return String(string).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function esc(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
