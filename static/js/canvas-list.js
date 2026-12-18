// canvas-list.js — Project Workspace (Atelier Library + List + Spatial Board).
// Self-contained; relies only on global fetch / StudioI18n / lucide.

/* ===== Small helpers ===== */
function refreshIcons(){ if(window.lucide) lucide.createIcons(); }
function langIsEn(){ return window.StudioI18n?.lang?.() === 'en'; }
function escapeHtml(str){ return String(str == null ? '' : str).replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s])); }
function escapeAttr(str){ return escapeHtml(str); }
function L(zh, en){ return langIsEn() ? en : zh; }

const CANVAS_LIST_PROJECT_KEY = 'canvasListCurrentProjectId';
const CANVAS_LIST_MODE_KEY = 'canvasListWorkspaceMode';
const CANVAS_LIST_VIEW_KEY = 'canvasListViewMode';

function rememberedProjectId(){
    try {
        return new URLSearchParams(window.location.search).get('project') || localStorage.getItem(CANVAS_LIST_PROJECT_KEY) || 'default';
    } catch(e){
        return 'default';
    }
}
function rememberProjectId(pid){
    if(!pid) return;
    try { localStorage.setItem(CANVAS_LIST_PROJECT_KEY, pid); } catch(e){}
}

function rememberedWorkspaceMode(){
    try {
        const m = localStorage.getItem(CANVAS_LIST_MODE_KEY);
        return (m === 'all' || m === 'library' || m === 'board') ? m : 'library';
    } catch(e){
        return 'library';
    }
}
function rememberWorkspaceMode(m){
    try { localStorage.setItem(CANVAS_LIST_MODE_KEY, m); } catch(e){}
}

function rememberedViewMode(){
    try {
        const v = localStorage.getItem(CANVAS_LIST_VIEW_KEY);
        return (v === 'grid' || v === 'list') ? v : 'grid';
    } catch(e){
        return 'grid';
    }
}
function rememberViewMode(v){
    try { localStorage.setItem(CANVAS_LIST_VIEW_KEY, v); } catch(e){}
}

function normalizeTsMs(value){
    const raw = Number(value);
    if(!raw || Number.isNaN(raw)) return 0;
    return raw < 10000000000 ? raw * 1000 : raw;
}

function formatCanvasTime(value){
    const ms = normalizeTsMs(value);
    if(!ms) return '--';
    const date = new Date(ms);
    if(Number.isNaN(date.getTime())) return '--';
    return date.toLocaleString(langIsEn() ? 'en-US' : 'zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
}

function formatEditDate(value){
    const ms = normalizeTsMs(value);
    if(!ms) return '--/--';
    const date = new Date(ms);
    if(Number.isNaN(date.getTime())) return '--/--';
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${mm}/${dd}`;
}

function firstTitleChar(title){
    const chars = Array.from(String(title || '').trim());
    return chars[0] || L('画', 'C');
}

function thumbPreviewUrl(url, width = 480){
    return `/api/media-preview?url=${encodeURIComponent(url)}&w=${width}`;
}

function renderThumbInner(c, width = 480){
    const ch = escapeHtml(firstTitleChar(c?.title));
    const url = String(c?.preview_url || '').trim();
    const imgHtml = url
        ? `<img class="ws-thumb-img" loading="lazy" alt="" src="${escapeAttr(thumbPreviewUrl(url, width))}" onerror="this.remove()">`
        : '';
    return `${imgHtml}<div class="ws-thumb-fallback" aria-hidden="true">${ch}</div>`;
}

function renderMiniThumbInner(c, width = 96){
    const ch = escapeHtml(firstTitleChar(c?.title));
    const url = String(c?.preview_url || '').trim();
    const imgHtml = url
        ? `<img loading="lazy" alt="" src="${escapeAttr(thumbPreviewUrl(url, width))}" onerror="this.remove()">`
        : '';
    return `<span class="ws-child-thumb-char" aria-hidden="true">${ch}</span>${imgHtml}`;
}

/* ===== DOM refs ===== */
const projectListEl = document.getElementById('projectList');
const projectSearchToggle = document.getElementById('projectSearchToggle');
const projectSearchRow = document.getElementById('projectSearchRow');
const projectSearchInput = document.getElementById('projectSearchInput');
const projectSearchClear = document.getElementById('projectSearchClear');
const trashEntryBtn = document.getElementById('trashEntry');
const trashBadge = document.getElementById('trashBadge');
const trashPanel = document.getElementById('trashPanel');
const trashListEl = document.getElementById('trashList');
const trashCloseBtn = document.getElementById('trashClose');
const newProjectBtn = document.getElementById('newProjectBtn');
const newProjectRow = document.getElementById('newProjectRow');
const newProjectInput = document.getElementById('newProjectInput');
const newProjectConfirm = document.getElementById('newProjectConfirm');
const newProjectCancel = document.getElementById('newProjectCancel');

const modeTabs = Array.from(document.querySelectorAll('.ws-mode-tab'));
const filterTabs = Array.from(document.querySelectorAll('.ws-filter-tab'));
const libraryView = document.getElementById('libraryView');
const boardView = document.getElementById('boardView');
const canvasGridEl = document.getElementById('canvasGrid');
const canvasListEl = document.getElementById('canvasList');
const libraryEmptyEl = document.getElementById('libraryEmpty');
const libraryEmptyTitleEl = document.getElementById('libraryEmptyTitle');
const libraryEmptySubEl = document.getElementById('libraryEmptySub');
const libraryResetFilterBtn = document.getElementById('libraryResetFilterBtn');
const libraryCreateCanvasBtn = document.getElementById('libraryCreateCanvasBtn');

const boardProjectName = document.getElementById('boardProjectName');
const boardCanvasCount = document.getElementById('boardCanvasCount');
const boardModeProjectName = document.getElementById('boardModeProjectName');
const boardModeCanvasCount = document.getElementById('boardModeCanvasCount');

const canvasSearchInput = document.getElementById('canvasSearchInput');
const canvasSearchClear = document.getElementById('canvasSearchClear');
const viewGridBtn = document.getElementById('viewGridBtn');
const viewListBtn = document.getElementById('viewListBtn');
const newCanvasBtn = document.getElementById('newCanvasBtn');
const boardNewCanvasBtn = document.getElementById('boardNewCanvasBtn');
const boardRefreshBtn = document.getElementById('boardRefresh');
const boardRefreshBtn2 = document.getElementById('boardRefresh2');
const boardResetViewBtn = document.getElementById('boardResetView');
const pasteCanvasBtn = document.getElementById('pasteCanvasBtn');
const boardPasteBtn = document.getElementById('boardPasteBtn');

const board = document.getElementById('board');
const boardWorld = document.getElementById('boardWorld');
const boardEmptyHint = document.getElementById('boardEmptyHint');
const emptyCreateCanvasBtn = document.getElementById('emptyCreateCanvasBtn');
const statusEl = document.getElementById('boardStatus');

const createCanvasModal = document.getElementById('createCanvasModal');
const createCanvasNameInput = document.getElementById('createCanvasNameInput');
const createCanvasProjectSelect = document.getElementById('createCanvasProjectSelect');
const createCanvasOpenAfter = document.getElementById('createCanvasOpenAfter');
const createCanvasClose = document.getElementById('createCanvasClose');
const createCanvasCancel = document.getElementById('createCanvasCancel');
const createCanvasSubmit = document.getElementById('createCanvasSubmit');

/* ===== State ===== */
let projects = [];
let canvases = [];
let deletedCanvases = [];
let currentProjectId = rememberedProjectId();
let workspaceMode = rememberedWorkspaceMode();  // 'all' | 'library' | 'board'
let viewMode = rememberedViewMode();            // 'grid' | 'list'
let filterTab = 'all';                          // 'all' | 'pinned'
let searchQuery = '';
let projectSearchQuery = '';
let pendingDeleteProjectId = null;
let statusTimer = null;
let clipboardCanvasId = null;

// Spatial board viewport
const viewport = { x: 0, y: 0, scale: 1 };
const MIN_SCALE = 0.3, MAX_SCALE = 2;

/* ===== Status toast ===== */
function setStatus(text){
    if(!statusEl) return;
    if(!text){ statusEl.classList.remove('show'); return; }
    statusEl.textContent = text;
    statusEl.classList.add('show');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => statusEl.classList.remove('show'), 2200);
}

/* ===== Spatial board viewport math ===== */
function applyViewport(){
    if(!boardWorld || !board) return;
    boardWorld.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
    board.style.backgroundSize = `${120 * viewport.scale}px ${120 * viewport.scale}px, ${120 * viewport.scale}px ${120 * viewport.scale}px, ${24 * viewport.scale}px ${24 * viewport.scale}px`;
    board.style.backgroundPosition = `${viewport.x}px ${viewport.y}px, ${viewport.x}px ${viewport.y}px, ${viewport.x}px ${viewport.y}px`;
}

function screenToWorld(clientX, clientY){
    const rect = board.getBoundingClientRect();
    return {
        x: (clientX - rect.left - viewport.x) / viewport.scale,
        y: (clientY - rect.top - viewport.y) / viewport.scale
    };
}

function boardCenterWorld(){
    return {
        x: (board.clientWidth / 2 - viewport.x) / viewport.scale,
        y: (board.clientHeight / 2 - viewport.y) / viewport.scale
    };
}

function resetView(){
    if(!board || !boardWorld || workspaceMode !== 'board') return;
    const cards = Array.from(boardWorld.querySelectorAll('.ws-card'));
    if(!cards.length || !board.clientWidth || !board.clientHeight){
        viewport.x = 0; viewport.y = 0; viewport.scale = 1; applyViewport();
        return;
    }
    const bounds = cards.reduce((acc, el) => {
        const x = parseFloat(el.style.left) || 0;
        const y = parseFloat(el.style.top) || 0;
        const w = el.offsetWidth || 248;
        const h = el.offsetHeight || 168;
        acc.minX = Math.min(acc.minX, x);
        acc.minY = Math.min(acc.minY, y);
        acc.maxX = Math.max(acc.maxX, x + w);
        acc.maxY = Math.max(acc.maxY, y + h);
        return acc;
    }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    const padding = board.clientWidth < 640 ? 20 : 40;
    const width = Math.max(1, bounds.maxX - bounds.minX);
    const height = Math.max(1, bounds.maxY - bounds.minY);
    const fitScale = Math.min(1, (board.clientWidth - padding * 2) / width, (board.clientHeight - padding * 2) / height);
    viewport.scale = board.clientWidth < 640 ? 1 : Math.min(MAX_SCALE, Math.max(0.85, fitScale));
    const fitsX = width * viewport.scale <= board.clientWidth - padding * 2;
    const fitsY = height * viewport.scale <= board.clientHeight - padding * 2;
    viewport.x = Math.round((fitsX ? (board.clientWidth - width * viewport.scale) / 2 : padding) - bounds.minX * viewport.scale);
    viewport.y = Math.round((fitsY ? Math.max(padding, (board.clientHeight - height * viewport.scale) / 2) : padding) - bounds.minY * viewport.scale);
    applyViewport();
}

/* ===== Spatial board pan & zoom ===== */
let panState = null;
function onBoardPanStart(e){
    if(e.button !== 0) return;
    if(e.target.closest('.ws-card') || e.target.closest('.ws-create-card') || e.target.closest('.ws-card-pop') || e.target.closest('button,input,textarea,select')) return;
    closeCardMenu();
    panState = { startX: e.clientX, startY: e.clientY, ox: viewport.x, oy: viewport.y, moved: false };
    board.classList.add('panning');
}
function onBoardPanMove(e){
    if(!panState) return;
    viewport.x = panState.ox + (e.clientX - panState.startX);
    viewport.y = panState.oy + (e.clientY - panState.startY);
    if(Math.abs(e.clientX - panState.startX) > 3 || Math.abs(e.clientY - panState.startY) > 3) panState.moved = true;
    applyViewport();
}
function onBoardPanEnd(){
    if(!panState) return;
    panState = null;
    board.classList.remove('panning');
}
function onBoardWheel(e){
    e.preventDefault();
    const rect = board.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const wx = (px - viewport.x) / viewport.scale;
    const wy = (py - viewport.y) / viewport.scale;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, viewport.scale * factor));
    viewport.scale = next;
    viewport.x = px - wx * next;
    viewport.y = py - wy * next;
    applyViewport();
}

/* ===== Data loading ===== */
function currentProject(){ return projects.find(p => p.id === currentProjectId) || projects[0] || null; }
function projectNameById(pid){
    const p = projects.find(x => x.id === (pid || 'default'));
    return p ? p.name : L('默认项目', 'Default');
}
function canvasesInProject(pid){
    return canvases.filter(c => (c.project || 'default') === pid);
}
function sortCanvases(list){
    return list.slice().sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if(pinDiff !== 0) return pinDiff;
        const tb = Number(b.updated_at || b.created_at || 0);
        const ta = Number(a.updated_at || a.created_at || 0);
        return tb - ta;
    });
}

let deferredLoadAllTimer = 0;
async function loadAll(options={}){
    if(!options?.force && typeof document !== 'undefined' && document.querySelector?.('.ws-project-name-input, .ws-card-title-input, .ws-create-input')){
        if(!deferredLoadAllTimer){
            deferredLoadAllTimer = setTimeout(() => {
                deferredLoadAllTimer = 0;
                loadAll(options);
            }, 400);
        }
        return;
    }
    try {
        const [pRes, cRes] = await Promise.all([
            fetch('/api/projects'),
            fetch('/api/canvases')
        ]);
        const pData = pRes.ok ? await pRes.json() : { projects: [] };
        const cData = cRes.ok ? await cRes.json() : { canvases: [] };
        projects = (pData.projects || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
        if(!projects.length) projects = [{ id: 'default', name: L('默认项目', 'Default'), order: 0, canvas_count: 0 }];
        canvases = cData.canvases || [];
        if(!projects.find(p => p.id === currentProjectId)){
            const def = projects.find(p => p.id === 'default') || projects[0];
            currentProjectId = def ? def.id : 'default';
        }
        rememberProjectId(currentProjectId);
        renderProjects();
        renderWorkspace();
        if(workspaceMode === 'board') requestAnimationFrame(resetView);
        refreshTrashCount();
    } catch(e){
        console.error(e);
        setStatus(L('加载失败', 'Load failed'));
    }
}

function projectCanvasCount(pid){
    const p = projects.find(x => x.id === pid);
    const live = canvasesInProject(pid).length;
    return canvases.length ? live : (p?.canvas_count || 0);
}

/* ===== Project sidebar list rendering ===== */
function renderProjects(){
    projectListEl.innerHTML = '';
    const pq = projectSearchQuery.trim().toLowerCase();
    let visibleCount = 0;

    projects.forEach(p => {
        if(pendingDeleteProjectId === p.id){
            visibleCount++;
            const box = document.createElement('div');
            box.className = 'ws-project-confirm';
            box.innerHTML = `
                <div class="ws-project-confirm-title">${L('删除项目', 'Delete project')}「${escapeHtml(p.name)}」？${L('其画布将移回默认项目。', 'Canvases move back to Default.')}</div>
                <div class="ws-project-confirm-actions">
                    <button class="ws-confirm-btn" type="button">${L('删除', 'Delete')}</button>
                    <button class="ws-cancel-btn" type="button">${L('取消', 'Cancel')}</button>
                </div>`;
            box.querySelector('.ws-confirm-btn').onclick = () => deleteProject(p.id);
            box.querySelector('.ws-cancel-btn').onclick = () => { pendingDeleteProjectId = null; renderProjects(); };
            projectListEl.appendChild(box);
            return;
        }

        if(pq && !(p.name || '').toLowerCase().includes(pq)) return;

        visibleCount++;
        const isDefault = p.id === 'default';
        const isActive = p.id === currentProjectId && workspaceMode !== 'all' && !trashPanel.classList.contains('active');
        const count = projectCanvasCount(p.id);

        const row = document.createElement('div');
        row.className = 'ws-project-row' + (isActive ? ' active' : '');
        row.dataset.projectId = p.id;
        row.innerHTML = `
            <span class="ws-project-icon"><i data-lucide="${isActive ? 'folder-open' : 'folder'}" class="w-4 h-4"></i></span>
            <span class="ws-project-name" title="${escapeAttr(p.name)}">${escapeHtml(p.name)}</span>
            <span class="ws-project-count">${count}</span>
            <span class="ws-project-actions">
                <button class="ws-proj-act rename" type="button" title="${L('重命名', 'Rename')}" aria-label="${L('重命名', 'Rename')}"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
                ${isDefault ? '' : `<button class="ws-proj-act del" type="button" title="${L('删除', 'Delete')}" aria-label="${L('删除', 'Delete')}"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>`}
            </span>`;

        row.onclick = e => {
            if(e.target.closest('.ws-proj-act')) return;
            selectProject(p.id);
        };

        const renameBtn = row.querySelector('.ws-proj-act.rename');
        if(renameBtn) renameBtn.onclick = e => { e.stopPropagation(); startProjectRename(p.id, row); };
        const delBtn = row.querySelector('.ws-proj-act.del');
        if(delBtn) delBtn.onclick = e => { e.stopPropagation(); pendingDeleteProjectId = p.id; renderProjects(); };

        projectListEl.appendChild(row);
    });

    if(visibleCount === 0){
        const emptyNote = document.createElement('div');
        emptyNote.className = 'ws-project-empty-note';
        emptyNote.textContent = L('未找到匹配的项目', 'No matching projects');
        projectListEl.appendChild(emptyNote);
    }

    refreshIcons();
}

function selectProject(pid){
    const needsSwitchMode = workspaceMode === 'all';
    if(needsSwitchMode){
        workspaceMode = 'library';
        rememberWorkspaceMode(workspaceMode);
    }
    currentProjectId = pid;
    rememberProjectId(pid);
    closeTrashView();
    renderProjects();
    renderWorkspace();
    if(workspaceMode === 'board') requestAnimationFrame(resetView);
}

function startProjectRename(pid, row){
    const p = projects.find(x => x.id === pid);
    if(!p) return;
    const nameEl = row.querySelector('.ws-project-name');
    if(!nameEl || nameEl.querySelector('input')) return;
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 60; input.value = p.name;
    input.className = 'ws-project-name-input';
    nameEl.replaceWith(input);
    input.focus(); input.select();
    input.onclick = e => e.stopPropagation();
    let done = false;
    const finish = commit => {
        if(done) return; done = true;
        const v = input.value.trim();
        if(commit && v && v !== p.name) renameProject(pid, v);
        else renderProjects();
    };
    input.onblur = () => finish(true);
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); finish(true); }
        if(e.key === 'Escape'){ e.preventDefault(); finish(false); }
    };
}

/* ===== Project CRUD ===== */
function openNewProject(){
    newProjectRow.classList.add('active');
    newProjectInput.value = '';
    newProjectInput.focus();
}
function closeNewProject(){
    newProjectRow.classList.remove('active');
    newProjectInput.value = '';
}
async function createProject(){
    const name = newProjectInput.value.trim() || L('新项目', 'New project');
    closeNewProject();
    try {
        const res = await fetch('/api/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if(!res.ok) throw new Error('create project failed');
        const data = await res.json();
        const proj = data.project;
        if(proj){
            projects.push(proj);
            projects.sort((a, b) => (a.order || 0) - (b.order || 0));
            selectProject(proj.id);
        }
    } catch(e){
        console.error(e); setStatus(L('创建项目失败', 'Create project failed'));
    }
}
async function renameProject(pid, name){
    const p = projects.find(x => x.id === pid);
    if(p) p.name = name;
    renderProjects();
    updateWorkspaceHeader();
    try {
        const res = await fetch(`/api/projects/${encodeURIComponent(pid)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if(!res.ok) throw new Error('rename project failed');
    } catch(e){ console.error(e); setStatus(L('重命名失败', 'Rename failed')); loadAll(); }
}
async function deleteProject(pid){
    pendingDeleteProjectId = null;
    try {
        const res = await fetch(`/api/projects/${encodeURIComponent(pid)}`, { method: 'DELETE' });
        if(!res.ok) throw new Error('delete project failed');
        canvases.forEach(c => { if((c.project || 'default') === pid) c.project = 'default'; });
        projects = projects.filter(p => p.id !== pid);
        if(currentProjectId === pid) currentProjectId = 'default';
        rememberProjectId(currentProjectId);
        renderProjects();
        renderWorkspace();
    } catch(e){ console.error(e); setStatus(L('删除项目失败', 'Delete project failed')); loadAll(); }
}

/* ===== Main workspace rendering ===== */
function getFilteredCanvases(){
    const base = workspaceMode === 'all' ? canvases : canvasesInProject(currentProjectId);
    const afterPin = filterTab === 'pinned' ? base.filter(c => !!c.pinned) : base;
    const q = searchQuery.trim().toLowerCase();
    const afterSearch = q
        ? afterPin.filter(c => {
            const t = String(c.title || '').toLowerCase();
            const pn = projectNameById(c.project).toLowerCase();
            return t.includes(q) || pn.includes(q);
        })
        : afterPin;
    return sortCanvases(afterSearch);
}

function updateWorkspaceHeader(filteredItems){
    const p = currentProject();
    const projectLabel = workspaceMode === 'all' ? L('全部项目', 'All projects') : (p ? p.name : L('默认项目', 'Default'));
    const countNum = Array.isArray(filteredItems) ? filteredItems.length : canvasesInProject(currentProjectId).length;
    if(boardProjectName) boardProjectName.textContent = projectLabel;
    if(boardCanvasCount) boardCanvasCount.textContent = String(countNum);
    if(boardModeProjectName) boardModeProjectName.textContent = p ? p.name : L('默认项目', 'Default');
    if(boardModeCanvasCount) boardModeCanvasCount.textContent = String(canvasesInProject(currentProjectId).length);
}

function syncControlsState(){
    modeTabs.forEach(btn => {
        const active = btn.dataset.mode === workspaceMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    filterTabs.forEach(btn => {
        const active = btn.dataset.filter === filterTab;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    viewGridBtn?.classList.toggle('active', viewMode === 'grid');
    viewGridBtn?.setAttribute('aria-pressed', viewMode === 'grid' ? 'true' : 'false');
    viewListBtn?.classList.toggle('active', viewMode === 'list');
    viewListBtn?.setAttribute('aria-pressed', viewMode === 'list' ? 'true' : 'false');
}

function renderWorkspace(){
    closeCardMenu();
    syncControlsState();

    const isBoard = workspaceMode === 'board';
    libraryView.style.display = isBoard ? 'none' : 'flex';
    boardView.style.display = isBoard ? 'flex' : 'none';

    if(isBoard){
        updateWorkspaceHeader();
        renderBoard();
        return;
    }

    const items = getFilteredCanvases();
    updateWorkspaceHeader(items);
    updatePasteBtn();

    const hasActiveFilter = filterTab !== 'all' || !!searchQuery.trim();
    if(viewMode === 'grid'){
        if(items.length === 0 && hasActiveFilter){
            canvasGridEl.style.display = 'none';
            canvasListEl.style.display = 'none';
            showLibraryEmpty(true);
        } else {
            canvasGridEl.style.display = 'grid';
            canvasListEl.style.display = 'none';
            libraryEmptyEl.style.display = 'none';
            renderGrid(items);
        }
    } else {
        canvasGridEl.style.display = 'none';
        if(items.length === 0){
            canvasListEl.style.display = 'none';
            showLibraryEmpty(hasActiveFilter);
        } else {
            canvasListEl.style.display = 'flex';
            libraryEmptyEl.style.display = 'none';
            renderList(items);
        }
    }
    refreshIcons();
}

function showLibraryEmpty(hasFilter){
    libraryEmptyEl.style.display = 'flex';
    if(hasFilter){
        libraryEmptyTitleEl.textContent = filterTab === 'pinned' && !searchQuery.trim()
            ? L('暂无已置顶画布', 'No pinned canvases')
            : L('未找到匹配的画布', 'No matching canvases');
        libraryEmptySubEl.textContent = L('可以尝试清空筛选条件，或直接新建一块画布', 'Reset filters or create a new canvas');
        libraryResetFilterBtn.style.display = 'inline-flex';
    } else {
        libraryEmptyTitleEl.textContent = L('暂无画布', 'No canvases');
        libraryEmptySubEl.textContent = L('点击右侧「新建画布」开始创作', 'Click New Canvas to start creating');
        libraryResetFilterBtn.style.display = 'none';
    }
}

/* ===== Grid view rendering ===== */
function renderGrid(items){
    canvasGridEl.innerHTML = '';

    // First card: "+ 新建画布"
    const createTile = document.createElement('button');
    createTile.type = 'button';
    createTile.className = 'ws-create-tile';
    createTile.id = 'gridCreateCanvasTile';
    createTile.innerHTML = `
        <span class="ws-create-circle"><i data-lucide="plus" class="w-4 h-4"></i></span>
        <span class="ws-create-label">${L('新建画布', 'New Canvas')}</span>`;
    createTile.onclick = () => openCreateModal();
    canvasGridEl.appendChild(createTile);

    items.forEach(c => canvasGridEl.appendChild(buildGridCard(c)));
}

function buildGridCard(c){
    const card = document.createElement('div');
    card.className = 'ws-grid-card' + (clipboardCanvasId === c.id ? ' cut' : '');
    card.dataset.canvasId = c.id;
    const titleText = c.title || L('未命名画布', 'Untitled');
    const dateStr = formatEditDate(c.updated_at || c.created_at);
    const nodeNum = c.node_count != null ? c.node_count : 0;
    const pinIcon = c.pinned ? `<span class="ws-pin-dot" title="${L('已置顶', 'Pinned')}"><i data-lucide="pin" class="w-3 h-3"></i></span>` : '';

    const pinBadge = c.pinned ? `<span class="ws-thumb-badge">${pinIcon}<span>${L('已置顶', 'Pinned')}</span></span>` : '';

    card.innerHTML = `
        <div class="ws-thumb">
            ${renderThumbInner(c, 480)}
            ${pinBadge}
            <button class="ws-card-menu" type="button" title="${L('更多', 'More')}" aria-label="${L('更多', 'More')}"><i data-lucide="more-horizontal" class="w-4 h-4"></i></button>
        </div>
        <div class="ws-grid-body">
            <div class="ws-card-title" title="${escapeAttr(titleText)}">${escapeHtml(titleText)}</div>
            <div class="ws-grid-meta">${L('编辑于', 'Edited')} ${dateStr} · ${nodeNum} ${L('节点', 'nodes')}</div>
            <div class="ws-card-delete-confirm">
                <div class="ws-card-delete-title">${L('移入回收站？', 'Move to trash?')}</div>
                <div class="ws-card-delete-actions">
                    <button class="ws-card-delete-yes" type="button">${L('删除', 'Delete')}</button>
                    <button class="ws-card-delete-no" type="button">${L('取消', 'Cancel')}</button>
                </div>
            </div>
        </div>`;

    card.onclick = e => {
        if(e.target.closest('.ws-card-menu') || e.target.closest('.ws-card-delete-confirm') || card.querySelector('.ws-card-title-input')) return;
        openCanvas(c);
    };
    const menuBtn = card.querySelector('.ws-card-menu');
    menuBtn.onclick = e => { e.stopPropagation(); openCardMenu(c.id, menuBtn); };
    card.querySelector('.ws-card-delete-confirm').onclick = e => e.stopPropagation();
    card.querySelector('.ws-card-delete-yes').onclick = e => { e.stopPropagation(); deleteCanvas(c.id); };
    card.querySelector('.ws-card-delete-no').onclick = e => { e.stopPropagation(); card.classList.remove('confirming-delete'); };
    return card;
}

/* ===== List view rendering ===== */
function renderList(items){
    canvasListEl.innerHTML = '';
    const header = document.createElement('div');
    header.className = 'ws-list-header';
    header.innerHTML = `
        <span>${L('名称', 'Name')}</span>
        <span>${L('所属项目', 'Project')}</span>
        <span>${L('节点', 'Nodes')}</span>
        <span>${L('最近编辑', 'Edited')}</span>
        <span></span>`;
    canvasListEl.appendChild(header);

    items.forEach(c => canvasListEl.appendChild(buildListRow(c)));
}

function buildListRow(c){
    const row = document.createElement('div');
    row.className = 'ws-list-row' + (clipboardCanvasId === c.id ? ' cut' : '');
    row.dataset.canvasId = c.id;
    const titleText = c.title || L('未命名画布', 'Untitled');
    const dateStr = formatEditDate(c.updated_at || c.created_at);
    const nodeNum = c.node_count != null ? c.node_count : 0;
    const projName = projectNameById(c.project);
    const pinBadge = c.pinned ? `<span class="ws-pin-dot" title="${L('已置顶', 'Pinned')}"><i data-lucide="pin" class="w-3 h-3"></i></span>` : '';

    row.innerHTML = `
        <div class="ws-list-main">
            <div class="ws-list-thumb">${renderThumbInner(c, 160)}</div>
            <div class="ws-list-title-wrap">
                ${pinBadge}
                <span class="ws-card-title" title="${escapeAttr(titleText)}">${escapeHtml(titleText)}</span>
            </div>
        </div>
        <div class="ws-list-cell">${escapeHtml(projName)}</div>
        <div class="ws-list-cell">${nodeNum} ${L('节点', 'nodes')}</div>
        <div class="ws-list-cell">${L('编辑于', 'Edited')} ${dateStr}</div>
        <div class="ws-list-actions">
            <button class="ws-card-menu" type="button" title="${L('更多', 'More')}" aria-label="${L('更多', 'More')}"><i data-lucide="more-horizontal" class="w-4 h-4"></i></button>
        </div>
        <div class="ws-card-delete-confirm">
            <div class="ws-card-delete-title">${L('确认将该画布移入回收站？', 'Move this canvas to trash?')}</div>
            <div class="ws-card-delete-actions">
                <button class="ws-card-delete-yes" type="button">${L('删除', 'Delete')}</button>
                <button class="ws-card-delete-no" type="button">${L('取消', 'Cancel')}</button>
            </div>
        </div>`;

    row.onclick = e => {
        if(e.target.closest('.ws-card-menu') || e.target.closest('.ws-card-delete-confirm') || row.querySelector('.ws-card-title-input')) return;
        openCanvas(c);
    };
    const menuBtn = row.querySelector('.ws-card-menu');
    menuBtn.onclick = e => { e.stopPropagation(); openCardMenu(c.id, menuBtn); };
    row.querySelector('.ws-card-delete-confirm').onclick = e => e.stopPropagation();
    row.querySelector('.ws-card-delete-yes').onclick = e => { e.stopPropagation(); deleteCanvas(c.id); };
    row.querySelector('.ws-card-delete-no').onclick = e => { e.stopPropagation(); row.classList.remove('confirming-delete'); };
    return row;
}

/* ===== Spatial board rendering (pan/zoom, compatible with board_x/board_y) ===== */
function autoLayoutNulls(items){
    const X0 = 40, Y0 = 40, XSTRIDE = 276, YSTRIDE = 208, COLS = 4;
    const positioned = items.filter(c => c.board_x != null && c.board_y != null);
    const nulls = items.filter(c => c.board_x == null || c.board_y == null);
    let i = positioned.length;
    nulls.forEach(c => {
        const col = i % COLS, rowIdx = Math.floor(i / COLS);
        c.board_x = X0 + col * XSTRIDE;
        c.board_y = Y0 + rowIdx * YSTRIDE;
        i++;
        persistMeta(c.id, { board_x: c.board_x, board_y: c.board_y });
    });
}

function renderBoard(){
    const items = canvasesInProject(currentProjectId);
    autoLayoutNulls(items);
    boardWorld.innerHTML = '';
    items.forEach(c => boardWorld.appendChild(buildBoardCard(c)));
    boardEmptyHint.classList.toggle('hidden', items.length > 0);
    updatePasteBtn();
    refreshIcons();
}

function buildBoardCard(c){
    const card = document.createElement('div');
    card.className = 'ws-card' + (clipboardCanvasId === c.id ? ' cut' : '');
    card.dataset.canvasId = c.id;
    card.style.left = (c.board_x || 0) + 'px';
    card.style.top = (c.board_y || 0) + 'px';
    const titleText = c.title || L('未命名画布', 'Untitled');
    const dateStr = formatEditDate(c.updated_at || c.created_at);
    const nodeNum = c.node_count != null ? c.node_count : 0;

    const pinBadge = c.pinned ? `<span class="ws-thumb-badge"><span class="ws-pin-dot" title="${L('已置顶', 'Pinned')}"><i data-lucide="pin" class="w-3 h-3"></i></span><span>${L('已置顶', 'Pinned')}</span></span>` : '';

    card.innerHTML = `
        <div class="ws-board-thumb">
            ${renderThumbInner(c, 360)}
            ${pinBadge}
            <button class="ws-card-menu" type="button" title="${L('更多', 'More')}" aria-label="${L('更多', 'More')}"><i data-lucide="more-horizontal" class="w-4 h-4"></i></button>
        </div>
        <div class="ws-card-title" title="${escapeAttr(titleText)}">${escapeHtml(titleText)}</div>
        <div class="ws-card-meta">${L('编辑于', 'Edited')} ${dateStr} · ${nodeNum} ${L('节点', 'nodes')}</div>
        <div class="ws-card-delete-confirm">
            <div class="ws-card-delete-title">${L('移入回收站？', 'Move to trash?')}</div>
            <div class="ws-card-delete-actions">
                <button class="ws-card-delete-yes" type="button">${L('删除', 'Delete')}</button>
                <button class="ws-card-delete-no" type="button">${L('取消', 'Cancel')}</button>
            </div>
        </div>`;
    attachCardDrag(card, c);
    const menuBtn = card.querySelector('.ws-card-menu');
    menuBtn.onmousedown = e => e.stopPropagation();
    menuBtn.onclick = e => { e.stopPropagation(); openCardMenu(c.id, menuBtn); };
    card.querySelector('.ws-card-delete-confirm').onmousedown = e => e.stopPropagation();
    card.querySelector('.ws-card-delete-yes').onclick = e => { e.stopPropagation(); deleteCanvas(c.id); };
    card.querySelector('.ws-card-delete-no').onclick = e => { e.stopPropagation(); card.classList.remove('confirming-delete'); };
    return card;
}

/* ===== Board card drag vs click ===== */
function attachCardDrag(card, c){
    card.addEventListener('mousedown', e => {
        if(e.button !== 0) return;
        if(e.target.closest('.ws-card-menu')) return;
        if(e.target.closest('.ws-card-delete-confirm')) return;
        if(card.querySelector('.ws-card-title-input')) return;
        e.stopPropagation();
        closeCardMenu();
        const startWorld = screenToWorld(e.clientX, e.clientY);
        const origX = c.board_x || 0, origY = c.board_y || 0;
        let moved = false;
        const onMove = ev => {
            const w = screenToWorld(ev.clientX, ev.clientY);
            const dx = w.x - startWorld.x, dy = w.y - startWorld.y;
            if(!moved && (Math.abs(dx * viewport.scale) > 5 || Math.abs(dy * viewport.scale) > 5)){
                moved = true; card.classList.add('dragging');
            }
            if(moved){
                c.board_x = origX + dx; c.board_y = origY + dy;
                card.style.left = c.board_x + 'px';
                card.style.top = c.board_y + 'px';
            }
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            card.classList.remove('dragging');
            if(moved){
                persistMeta(c.id, { board_x: Math.round(c.board_x), board_y: Math.round(c.board_y) });
            } else {
                openCanvas(c);
            }
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    });
}

const SMART_CANVAS_ENTRY_VERSION = (() => {
    try {
        const currentScript = document.currentScript || [...document.scripts].find(s => /canvas-list\.js/i.test(s.src || ''));
        if (currentScript?.src) {
            const v = new URL(currentScript.src, window.location.origin).searchParams.get('v');
            if (v) return v;
        }
    } catch (_) {}
    return '2026.12.15.2';
})();

function openCanvas(c){
    const enc = encodeURIComponent(c.id);
    const project = encodeURIComponent(c.project || currentProjectId || 'default');
    rememberProjectId(c.project || currentProjectId || 'default');
    window.location.href = `/static/smart-canvas.html?id=${enc}&project=${project}&v=${encodeURIComponent(SMART_CANVAS_ENTRY_VERSION)}`;
}

/* ===== Centered Create Canvas Modal ===== */
function openCreateModal(){
    closeCreateCard();
    closeCardMenu();
    if(!createCanvasModal) return;
    createCanvasProjectSelect.innerHTML = '';
    projects.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        if(p.id === currentProjectId) opt.selected = true;
        createCanvasProjectSelect.appendChild(opt);
    });
    createCanvasNameInput.value = '';
    createCanvasModal.hidden = false;
    setTimeout(() => createCanvasNameInput.focus(), 20);
    refreshIcons();
}

function closeCreateModal(){
    if(createCanvasModal) createCanvasModal.hidden = true;
}

async function createCanvasFromModal(){
    const title = createCanvasNameInput.value.trim();
    const targetPid = createCanvasProjectSelect.value || currentProjectId || 'default';
    const openAfter = !!createCanvasOpenAfter?.checked;
    closeCreateModal();
    await createCanvasRequest(title, targetPid, null, openAfter);
}

/* ===== Inline board create flow (double-click on spatial board) ===== */
let createCardEl = null;
function closeCreateCard(){ createCardEl?.remove(); createCardEl = null; }
function openCreateCard(worldPt){
    closeCreateCard();
    closeCardMenu();
    const el = document.createElement('div');
    el.className = 'ws-create-card';
    el.style.left = worldPt.x + 'px';
    el.style.top = worldPt.y + 'px';
    el.innerHTML = `
        <div class="ws-create-title">${L('新建画布', 'New canvas')}</div>
        <input class="ws-create-input" type="text" maxlength="80" placeholder="${L('画布名称（可留空）', 'Canvas name (optional)')}">
        <div class="ws-create-actions">
            <button class="ws-create-confirm" type="button">${L('创建', 'Create')}</button>
            <button class="ws-create-cancel" type="button">${L('取消', 'Cancel')}</button>
        </div>`;
    boardWorld.appendChild(el);
    createCardEl = el;
    el.addEventListener('mousedown', e => e.stopPropagation());
    const input = el.querySelector('.ws-create-input');
    input.focus();
    const confirm = () => {
        const t = input.value.trim();
        closeCreateCard();
        createCanvasRequest(t, currentProjectId, worldPt, false);
    };
    el.querySelector('.ws-create-confirm').onclick = confirm;
    el.querySelector('.ws-create-cancel').onclick = closeCreateCard;
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); confirm(); }
        if(e.key === 'Escape'){ e.preventDefault(); closeCreateCard(); }
    };
}

async function createCanvasRequest(title, projectId, worldPt, openAfter){
    const base = L('未命名画布', 'Untitled Canvas');
    const name = title || `${base} ${new Date().toLocaleTimeString(langIsEn() ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    const pid = projectId || currentProjectId || 'default';
    const payload = {
        title: name,
        icon: 'sparkles',
        kind: 'smart',
        project: pid
    };
    if(worldPt){
        payload.board_x = Math.round(worldPt.x);
        payload.board_y = Math.round(worldPt.y);
    }
    try {
        const res = await fetch('/api/canvases', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if(!res.ok) throw new Error('create canvas failed');
        const data = await res.json();
        const nc = data.canvas;
        if(nc){
            if(nc.project == null) nc.project = pid;
            if(nc.node_count == null) nc.node_count = Array.isArray(nc.nodes) ? nc.nodes.length : 0;
            if(nc.preview_url == null) nc.preview_url = '';
            if(worldPt){
                if(nc.board_x == null) nc.board_x = Math.round(worldPt.x);
                if(nc.board_y == null) nc.board_y = Math.round(worldPt.y);
            }
            canvases.unshift(nc);
            if(workspaceMode !== 'all' && pid !== currentProjectId){
                currentProjectId = pid;
                rememberProjectId(pid);
            }
            renderProjects();
            renderWorkspace();
            setStatus(L('已创建画布', 'Canvas created'));
            if(openAfter) openCanvas(nc);
        }
    } catch(e){
        console.error(e);
        setStatus(L('创建失败', 'Create failed'));
    }
}

/* ===== Card context menu ===== */
function activeCardsRoot(){
    if(workspaceMode === 'board') return boardWorld;
    return viewMode === 'list' ? canvasListEl : canvasGridEl;
}

function closeCardMenu(){ document.querySelector('.ws-card-pop')?.remove(); }
function openCardMenu(canvasId, anchorBtn){
    closeCardMenu();
    const c = canvases.find(x => x.id === canvasId);
    if(!c) return;
    const pop = document.createElement('div');
    pop.className = 'ws-card-pop';
    const pinLabel = c.pinned ? L('取消置顶', 'Unpin') : L('置顶画布', 'Pin to top');
    pop.innerHTML = `
        <button class="ws-pop-item" data-act="pin"><i data-lucide="pin" class="w-4 h-4"></i><span>${pinLabel}</span></button>
        <button class="ws-pop-item" data-act="rename"><i data-lucide="pencil" class="w-4 h-4"></i><span>${L('重命名', 'Rename')}</span></button>
        <button class="ws-pop-item" data-act="export"><i data-lucide="download" class="w-4 h-4"></i><span>${L('导出画布', 'Export canvas')}</span></button>
        <button class="ws-pop-item" data-act="export-assets"><i data-lucide="archive" class="w-4 h-4"></i><span>${L('导出画布 + 资源', 'Export with assets')}</span></button>
        <button class="ws-pop-item" data-act="cut"><i data-lucide="scissors" class="w-4 h-4"></i><span>${L('剪切到其他项目', 'Cut to project')}</span></button>
        <div class="ws-pop-sep"></div>
        <button class="ws-pop-item danger" data-act="delete"><i data-lucide="trash-2" class="w-4 h-4"></i><span>${L('删除', 'Delete')}</span></button>`;
    document.body.appendChild(pop);

    // anchorBtn may live inside zoomed .workspace; map rect cleanly into body viewport
    const r = anchorBtn.getBoundingClientRect();
    const zoomScale = (() => {
        if(!anchorBtn.closest('.workspace')) return 1;
        const z = parseFloat(getComputedStyle(document.getElementById('workspace')).zoom || '1');
        return Number.isFinite(z) && z > 0 ? z : 1;
    })();
    const ar = {
        left: r.left * zoomScale,
        right: r.right * zoomScale,
        top: r.top * zoomScale,
        bottom: r.bottom * zoomScale
    };
    const w = pop.offsetWidth || 210, h = pop.offsetHeight || 220;
    let left = Math.min(ar.left, window.innerWidth - w - 12);
    let top = ar.bottom + 6;
    if(top + h > window.innerHeight - 12) top = ar.top - h - 6;
    pop.style.left = Math.round(Math.max(12, left)) + 'px';
    pop.style.top = Math.round(Math.max(12, top)) + 'px';

    pop.querySelector('[data-act="pin"]').onclick = () => { closeCardMenu(); togglePinCanvas(canvasId); };
    pop.querySelector('[data-act="rename"]').onclick = () => { closeCardMenu(); startCardRename(canvasId); };
    pop.querySelector('[data-act="export"]').onclick = () => { closeCardMenu(); exportCanvas(canvasId); };
    pop.querySelector('[data-act="export-assets"]').onclick = () => { closeCardMenu(); exportCanvasWithResources(canvasId); };
    pop.querySelector('[data-act="cut"]').onclick = () => { closeCardMenu(); cutCanvas(canvasId); };
    pop.querySelector('[data-act="delete"]').onclick = () => { closeCardMenu(); showCardDeleteConfirm(canvasId); };
    refreshIcons();
}

function showCardDeleteConfirm(canvasId){
    const root = activeCardsRoot();
    if(!root) return;
    const card = root.querySelector(`[data-canvas-id="${CSS.escape(canvasId)}"]`);
    if(!card) return;
    document.querySelectorAll('.confirming-delete').forEach(el => {
        if(el !== card) el.classList.remove('confirming-delete');
    });
    card.classList.add('confirming-delete');
}

async function togglePinCanvas(canvasId){
    const c = canvases.find(x => x.id === canvasId);
    if(!c) return;
    const nextPinned = !c.pinned;
    c.pinned = nextPinned;
    renderWorkspace();
    await persistMeta(canvasId, { pinned: nextPinned });
    setStatus(nextPinned ? L('已置顶', 'Pinned') : L('已取消置顶', 'Unpinned'));
}

/* ===== Export canvas (JSON) ===== */
async function exportCanvas(id){
    const c = canvases.find(x => x.id === id);
    setStatus(L('正在导出...', 'Exporting...'));
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`);
        if(!res.ok) throw new Error('export failed');
        const data = await res.json();
        const cv = data.canvas || data;
        const base = String((c?.title) || cv.title || 'canvas').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'canvas';
        const blob = new Blob([JSON.stringify(cv, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = base + '.json';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        setStatus(L('已导出', 'Exported'));
    } catch(e){ console.error(e); setStatus(L('导出失败', 'Export failed')); }
}

/* ===== Export canvas with referenced resources (ZIP) ===== */
const ZIP_ENCODER = new TextEncoder();
let ZIP_CRC_TABLE = null;

function safeExportBase(name, fallback = 'canvas'){
    return String(name || fallback).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || fallback;
}
function isCanvasResourceUrl(url){
    return url.startsWith('/assets/') || url.startsWith('/output/') || /^https?:\/\//i.test(url);
}
function collectCanvasResourceUrls(value, out = [], seen = new Set()){
    if(value == null) return out;
    if(typeof value === 'string'){
        const text = value.trim();
        if(isCanvasResourceUrl(text) && !seen.has(text)){
            seen.add(text);
            out.push(text);
        }
        return out;
    }
    if(Array.isArray(value)){
        value.forEach(item => collectCanvasResourceUrls(item, out, seen));
        return out;
    }
    if(typeof value === 'object'){
        Object.values(value).forEach(item => collectCanvasResourceUrls(item, out, seen));
    }
    return out;
}
function exportResourceName(url, index, used){
    let name = '';
    try {
        const parsed = new URL(url, location.origin);
        name = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    } catch(e) {
        name = String(url || '').split(/[?#]/)[0].split('/').pop() || '';
    }
    name = safeExportBase(name || `resource-${String(index + 1).padStart(3, '0')}`, `resource-${index + 1}`);
    if(!/\.[a-z0-9]{1,8}$/i.test(name)) name += '.bin';
    let finalName = `resources/${name}`;
    const dot = finalName.lastIndexOf('.');
    const stem = dot > 0 ? finalName.slice(0, dot) : finalName;
    const ext = dot > 0 ? finalName.slice(dot) : '';
    let suffix = 2;
    while(used.has(finalName)){
        finalName = `${stem}-${suffix}${ext}`;
        suffix++;
    }
    used.add(finalName);
    return finalName;
}
async function fetchResourceBytes(url){
    const raw = String(url || '').trim();
    let res = null;
    if(!raw.startsWith('/')){
        res = await fetch(`/api/download-output?url=${encodeURIComponent(raw)}`);
    } else {
        res = await fetch(raw);
    }
    if(!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
}
function zipCrc32(bytes){
    if(!ZIP_CRC_TABLE){
        ZIP_CRC_TABLE = new Uint32Array(256);
        for(let i = 0; i < 256; i++){
            let c = i;
            for(let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
            ZIP_CRC_TABLE[i] = c >>> 0;
        }
    }
    let crc = 0xffffffff;
    for(let i = 0; i < bytes.length; i++) crc = ZIP_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}
function zipDosTime(date = new Date()){
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const year = Math.max(1980, date.getFullYear());
    const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, day };
}
function zipHeader(signature, size){
    const bytes = new Uint8Array(size);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, signature, true);
    return { bytes, view };
}
function createZipBlob(entries){
    const now = zipDosTime();
    const files = [];
    const central = [];
    let offset = 0;
    entries.forEach(entry => {
        const nameBytes = ZIP_ENCODER.encode(entry.name);
        const data = entry.bytes instanceof Uint8Array ? entry.bytes : ZIP_ENCODER.encode(String(entry.bytes || ''));
        const crc = zipCrc32(data);
        const local = zipHeader(0x04034b50, 30 + nameBytes.length);
        local.view.setUint16(4, 20, true);
        local.view.setUint16(6, 0x0800, true);
        local.view.setUint16(8, 0, true);
        local.view.setUint16(10, now.time, true);
        local.view.setUint16(12, now.day, true);
        local.view.setUint32(14, crc, true);
        local.view.setUint32(18, data.length, true);
        local.view.setUint32(22, data.length, true);
        local.view.setUint16(26, nameBytes.length, true);
        local.bytes.set(nameBytes, 30);
        files.push(local.bytes, data);

        const cd = zipHeader(0x02014b50, 46 + nameBytes.length);
        cd.view.setUint16(4, 20, true);
        cd.view.setUint16(6, 20, true);
        cd.view.setUint16(8, 0x0800, true);
        cd.view.setUint16(10, 0, true);
        cd.view.setUint16(12, now.time, true);
        cd.view.setUint16(14, now.day, true);
        cd.view.setUint32(16, crc, true);
        cd.view.setUint32(20, data.length, true);
        cd.view.setUint32(24, data.length, true);
        cd.view.setUint16(28, nameBytes.length, true);
        cd.view.setUint32(42, offset, true);
        cd.bytes.set(nameBytes, 46);
        central.push(cd.bytes);
        offset += local.bytes.length + data.length;
    });
    const centralSize = central.reduce((sum, bytes) => sum + bytes.length, 0);
    const end = zipHeader(0x06054b50, 22);
    end.view.setUint16(8, entries.length, true);
    end.view.setUint16(10, entries.length, true);
    end.view.setUint32(12, centralSize, true);
    end.view.setUint32(16, offset, true);
    return new Blob([...files, ...central, end.bytes], { type:'application/zip' });
}
async function exportCanvasWithResources(id){
    const c = canvases.find(x => x.id === id);
    setStatus(L('正在收集资源...', 'Collecting assets...'));
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`);
        if(!res.ok) throw new Error('export failed');
        const data = await res.json();
        const cv = data.canvas || data;
        const base = safeExportBase((c?.title) || cv.title || 'canvas');
        const urls = collectCanvasResourceUrls(cv).slice(0, 1000);
        const usedNames = new Set(['canvas.json', 'resources-manifest.json']);
        const entries = [{ name:'canvas.json', bytes:ZIP_ENCODER.encode(JSON.stringify(cv, null, 2)) }];
        const manifest = [];
        let skipped = 0;
        for(let i = 0; i < urls.length; i++){
            const url = urls[i];
            try {
                const bytes = await fetchResourceBytes(url);
                const name = exportResourceName(url, i, usedNames);
                entries.push({ name, bytes });
                manifest.push({ url, file:name, size:bytes.length });
            } catch(e) {
                skipped++;
                manifest.push({ url, skipped:true, reason:String(e?.message || e || 'fetch failed').slice(0, 120) });
            }
        }
        entries.push({ name:'resources-manifest.json', bytes:ZIP_ENCODER.encode(JSON.stringify({ canvas_id:id, resources:manifest }, null, 2)) });
        const blob = createZipBlob(entries);
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = `${base}.zip`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 1500);
        const included = Math.max(0, entries.length - 2);
        setStatus(skipped
            ? L(`已导出，跳过 ${skipped} 个资源`, `Exported, skipped ${skipped} assets`)
            : L(`已导出 ${included} 个资源`, `Exported ${included} assets`));
    } catch(e){ console.error(e); setStatus(L('导出失败', 'Export failed')); }
}

/* ===== Cut / paste across projects ===== */
function cutCanvas(id){
    clipboardCanvasId = id;
    setStatus(L('已剪切，切换到目标项目后点“粘贴到此项目”', 'Cut — open another project, then Paste'));
    renderWorkspace();
}
function updatePasteBtn(){
    const show = !!clipboardCanvasId && canvases.some(x => x.id === clipboardCanvasId);
    if(pasteCanvasBtn) pasteCanvasBtn.style.display = (show && workspaceMode !== 'all') ? 'inline-flex' : 'none';
    if(boardPasteBtn) boardPasteBtn.style.display = show ? 'inline-flex' : 'none';
}
async function pasteCanvas(){
    if(!clipboardCanvasId) return;
    const c = canvases.find(x => x.id === clipboardCanvasId);
    const targetPid = currentProjectId;
    clipboardCanvasId = null;
    if(!c){ updatePasteBtn(); renderWorkspace(); return; }
    if((c.project || 'default') === targetPid){
        renderWorkspace();
        setStatus(L('已在当前项目', 'Already in this project'));
        return;
    }
    await moveCanvasToProject(c.id, targetPid);
}

function startCardRename(canvasId){
    const root = activeCardsRoot();
    const card = root?.querySelector(`[data-canvas-id="${CSS.escape(canvasId)}"]`);
    const c = canvases.find(x => x.id === canvasId);
    if(!card || !c) return;
    const titleEl = card.querySelector('.ws-card-title');
    if(!titleEl || titleEl.querySelector('input')) return;
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 80; input.value = c.title || '';
    input.className = 'ws-card-title-input';
    titleEl.innerHTML = ''; titleEl.appendChild(input);
    input.onmousedown = e => e.stopPropagation();
    input.onclick = e => e.stopPropagation();
    input.focus(); input.select();
    let done = false;
    const finish = commit => {
        if(done) return; done = true;
        const v = input.value.trim();
        if(commit && v && v !== c.title) setCanvasTitle(canvasId, v);
        else renderWorkspace();
    };
    input.onblur = () => finish(true);
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); finish(true); }
        if(e.key === 'Escape'){ e.preventDefault(); finish(false); }
    };
}

async function setCanvasTitle(id, title){
    const c = canvases.find(x => x.id === id);
    if(c) c.title = title;
    renderProjects();
    renderWorkspace();
    await persistMeta(id, { title });
}

async function moveCanvasToProject(id, projectId){
    const c = canvases.find(x => x.id === id);
    if(c) c.project = projectId;
    renderProjects();
    renderWorkspace();
    setStatus(L('已移动', 'Moved'));
    await persistMeta(id, { project: projectId });
}

async function persistMeta(id, patch){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/meta`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch)
        });
        if(!res.ok) throw new Error('meta save failed');
        const data = await res.json();
        if(data.canvas){
            const idx = canvases.findIndex(x => x.id === id);
            if(idx >= 0) canvases[idx] = { ...canvases[idx], ...data.canvas };
        }
    } catch(e){ console.error(e); setStatus(L('保存失败', 'Save failed')); }
}

/* ===== Delete canvas (soft -> trash) ===== */
async function deleteCanvas(id){
    const c = canvases.find(x => x.id === id);
    if(!c) return;
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if(!res.ok) throw new Error('delete failed');
        canvases = canvases.filter(x => x.id !== id);
        if(clipboardCanvasId === id) clipboardCanvasId = null;
        renderProjects();
        renderWorkspace();
        refreshTrashCount();
        setStatus(L('已移入回收站', 'Moved to trash'));
    } catch(e){ console.error(e); setStatus(L('删除失败', 'Delete failed')); }
}

/* ===== Trash / recycle bin ===== */
async function refreshTrashCount(){
    try {
        const res = await fetch('/api/canvases/trash');
        if(!res.ok) return;
        const data = await res.json();
        deletedCanvases = data.canvases || [];
        const n = deletedCanvases.length;
        trashBadge.textContent = String(n);
        trashBadge.classList.toggle('visible', n > 0);
    } catch(e){}
}
async function openTrashView(){
    trashEntryBtn.classList.add('active');
    trashPanel.classList.add('active');
    closeCardMenu(); closeCreateCard(); closeCreateModal();
    renderProjects();
    await loadTrash();
}
function closeTrashView(){
    trashEntryBtn.classList.remove('active');
    trashPanel.classList.remove('active');
}
async function loadTrash(){
    try {
        const res = await fetch('/api/canvases/trash');
        if(!res.ok) throw new Error('trash load failed');
        const data = await res.json();
        deletedCanvases = data.canvases || [];
        renderTrash();
        const n = deletedCanvases.length;
        trashBadge.textContent = String(n);
        trashBadge.classList.toggle('visible', n > 0);
    } catch(e){ console.error(e); setStatus(L('加载回收站失败', 'Load trash failed')); }
}
function renderTrash(){
    trashListEl.innerHTML = '';
    if(!deletedCanvases.length){
        const empty = document.createElement('div');
        empty.className = 'ws-trash-empty';
        empty.textContent = L('回收站为空', 'Trash is empty');
        trashListEl.appendChild(empty);
        return;
    }
    deletedCanvases.forEach(c => {
        const projName = projectNameById(c.project);
        const card = document.createElement('div');
        card.className = 'ws-trash-card';
        card.dataset.canvasId = c.id;
        card.innerHTML = `
            <div class="ws-thumb">
                ${renderThumbInner(c, 360)}
                <span class="ws-thumb-badge">${L('已删除', 'Trashed')}</span>
            </div>
            <div class="ws-card-title" title="${escapeAttr(c.title)}">${escapeHtml(c.title)}</div>
            <div class="ws-card-meta"><span>${escapeHtml(projName)}</span><span>·</span><span>${formatCanvasTime(c.deleted_at)}</span></div>
            <div class="ws-card-actions">
                <button class="ws-trash-act restore" type="button"><i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i><span>${L('恢复', 'Restore')}</span></button>
                <button class="ws-trash-act purge" type="button"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i><span>${L('彻底删除', 'Delete')}</span></button>
            </div>
            <div class="ws-trash-confirm">
                <div class="ws-trash-confirm-title">${L('彻底删除？不可恢复', 'Delete permanently?')}</div>
                <div class="ws-trash-confirm-actions">
                    <button class="ws-trash-confirm-yes" type="button">${L('删除', 'Delete')}</button>
                    <button class="ws-trash-confirm-no" type="button">${L('取消', 'Cancel')}</button>
                </div>
            </div>`;
        card.querySelector('.ws-trash-act.restore').onclick = () => restoreCanvas(c.id);
        card.querySelector('.ws-trash-act.purge').onclick = () => card.classList.add('confirming');
        card.querySelector('.ws-trash-confirm-yes').onclick = () => purgeCanvas(c.id);
        card.querySelector('.ws-trash-confirm-no').onclick = () => card.classList.remove('confirming');
        trashListEl.appendChild(card);
    });
    refreshIcons();
}
async function restoreCanvas(id){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/restore`, { method: 'POST' });
        if(!res.ok) throw new Error('restore failed');
        deletedCanvases = deletedCanvases.filter(c => c.id !== id);
        await loadAll();
        renderTrash();
        setStatus(L('已恢复', 'Restored'));
    } catch(e){ console.error(e); setStatus(L('恢复失败', 'Restore failed')); }
}
async function purgeCanvas(id){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/purge`, { method: 'DELETE' });
        if(!res.ok) throw new Error('purge failed');
        deletedCanvases = deletedCanvases.filter(c => c.id !== id);
        renderTrash();
        const n = deletedCanvases.length;
        trashBadge.textContent = String(n);
        trashBadge.classList.toggle('visible', n > 0);
        setStatus(L('已彻底删除', 'Deleted'));
    } catch(e){ console.error(e); setStatus(L('删除失败', 'Delete failed')); }
}

/* ===== Event bindings ===== */
// Top pill mode tabs
modeTabs.forEach(btn => {
    btn.addEventListener('click', () => {
        const nextMode = btn.dataset.mode;
        if(!nextMode) return;
        workspaceMode = nextMode;
        rememberWorkspaceMode(workspaceMode);
        closeTrashView();
        renderProjects();
        renderWorkspace();
        if(workspaceMode === 'board') requestAnimationFrame(resetView);
    });
});

// Secondary underline filter tabs
filterTabs.forEach(btn => {
    btn.addEventListener('click', () => {
        const nextFilter = btn.dataset.filter;
        if(!nextFilter || nextFilter === filterTab) return;
        filterTab = nextFilter;
        renderWorkspace();
    });
});

// Grid / List view switcher
viewGridBtn?.addEventListener('click', () => {
    if(viewMode === 'grid') return;
    viewMode = 'grid';
    rememberViewMode(viewMode);
    renderWorkspace();
});
viewListBtn?.addEventListener('click', () => {
    if(viewMode === 'list') return;
    viewMode = 'list';
    rememberViewMode(viewMode);
    renderWorkspace();
});

// Main canvas search
canvasSearchInput?.addEventListener('input', () => {
    searchQuery = canvasSearchInput.value;
    if(canvasSearchClear) canvasSearchClear.style.display = searchQuery ? 'inline-flex' : 'none';
    renderWorkspace();
});
canvasSearchClear?.addEventListener('click', () => {
    searchQuery = '';
    if(canvasSearchInput) canvasSearchInput.value = '';
    canvasSearchClear.style.display = 'none';
    renderWorkspace();
    canvasSearchInput?.focus();
});
libraryResetFilterBtn?.addEventListener('click', () => {
    filterTab = 'all';
    searchQuery = '';
    if(canvasSearchInput) canvasSearchInput.value = '';
    if(canvasSearchClear) canvasSearchClear.style.display = 'none';
    renderWorkspace();
});

// Sidebar project search
projectSearchToggle?.addEventListener('click', () => {
    const active = !projectSearchRow.classList.contains('active');
    projectSearchRow.classList.toggle('active', active);
    projectSearchToggle.classList.toggle('active', active);
    projectSearchToggle.setAttribute('aria-expanded', active ? 'true' : 'false');
    if(active){
        projectSearchInput.focus();
    } else {
        projectSearchQuery = '';
        projectSearchInput.value = '';
        projectSearchClear.style.display = 'none';
        renderProjects();
    }
});
projectSearchInput?.addEventListener('input', () => {
    projectSearchQuery = projectSearchInput.value;
    if(projectSearchClear) projectSearchClear.style.display = projectSearchQuery ? 'inline-flex' : 'none';
    renderProjects();
});
projectSearchClear?.addEventListener('click', () => {
    projectSearchQuery = '';
    projectSearchInput.value = '';
    projectSearchClear.style.display = 'none';
    renderProjects();
    projectSearchInput.focus();
});

// Spatial board interactions
board?.addEventListener('mousedown', onBoardPanStart);
document.addEventListener('mousemove', onBoardPanMove);
document.addEventListener('mouseup', onBoardPanEnd);
board?.addEventListener('wheel', onBoardWheel, { passive: false });
board?.addEventListener('dblclick', e => {
    if(e.target.closest('.ws-card') || e.target.closest('.ws-create-card')) return;
    openCreateCard(screenToWorld(e.clientX, e.clientY));
});

// Toolbar & board action buttons
newCanvasBtn?.addEventListener('click', openCreateModal);
boardNewCanvasBtn?.addEventListener('click', openCreateModal);
libraryCreateCanvasBtn?.addEventListener('click', openCreateModal);
emptyCreateCanvasBtn?.addEventListener('mousedown', e => e.stopPropagation());
emptyCreateCanvasBtn?.addEventListener('click', e => {
    e.stopPropagation();
    openCreateModal();
});
boardRefreshBtn?.addEventListener('click', loadAll);
boardRefreshBtn2?.addEventListener('click', loadAll);
boardResetViewBtn?.addEventListener('click', resetView);
pasteCanvasBtn?.addEventListener('click', pasteCanvas);
boardPasteBtn?.addEventListener('click', pasteCanvas);

// Create canvas modal events
createCanvasClose?.addEventListener('click', closeCreateModal);
createCanvasCancel?.addEventListener('click', closeCreateModal);
createCanvasSubmit?.addEventListener('click', createCanvasFromModal);
createCanvasModal?.addEventListener('click', e => {
    if(e.target === createCanvasModal) closeCreateModal();
});
createCanvasNameInput?.addEventListener('keydown', e => {
    e.stopPropagation();
    if(e.key === 'Enter'){ e.preventDefault(); createCanvasFromModal(); }
    if(e.key === 'Escape'){ e.preventDefault(); closeCreateModal(); }
});

// Sidebar project CRUD events
newProjectBtn?.addEventListener('click', openNewProject);
newProjectConfirm?.addEventListener('click', createProject);
newProjectCancel?.addEventListener('click', closeNewProject);
newProjectInput?.addEventListener('keydown', e => {
    if(e.key === 'Enter'){ e.preventDefault(); createProject(); }
    if(e.key === 'Escape'){ e.preventDefault(); closeNewProject(); }
});

// Trash entry events
trashEntryBtn?.addEventListener('click', () => {
    if(trashPanel.classList.contains('active')){
        closeTrashView();
        renderProjects();
    } else {
        openTrashView();
    }
});
trashCloseBtn?.addEventListener('click', () => {
    closeTrashView();
    renderProjects();
});

// Outside click & Escape
document.addEventListener('mousedown', e => {
    if(document.querySelector('.ws-card-pop') && !e.target.closest('.ws-card-pop') && !e.target.closest('.ws-card-menu')){
        closeCardMenu();
    }
    if(document.querySelector('.confirming-delete') && !e.target.closest('.confirming-delete')){
        document.querySelectorAll('.confirming-delete').forEach(el => el.classList.remove('confirming-delete'));
    }
});

document.addEventListener('keydown', e => {
    if(e.key !== 'Escape') return;
    closeCardMenu();
    closeCreateCard();
    closeCreateModal();
    document.querySelectorAll('.confirming-delete').forEach(el => el.classList.remove('confirming-delete'));
    if(trashPanel.classList.contains('active')){
        closeTrashView();
        renderProjects();
    }
});

// Cross-frame messages from parent (index.html)
window.addEventListener('message', event => {
    if(event.origin && event.origin !== location.origin) return;
    if(event.data?.type === 'studio-lang'){
        if(event.data.lang && window.StudioI18n) StudioI18n.set(event.data.lang);
        window.StudioI18n?.apply?.();
        renderProjects();
        renderWorkspace();
        if(trashPanel.classList.contains('active')) renderTrash();
        refreshIcons();
    } else if(event.data?.type === 'canvas-focus' || event.data?.type === 'canvas_updated'){
        loadAll();
    }
});

/* ===== Boot ===== */
window.StudioI18n?.apply?.();
applyViewport();
loadAll();
refreshIcons();
