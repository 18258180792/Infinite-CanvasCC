(function(global){
    'use strict';

    const STORAGE_KEY = 'mj_studio_state_v1';

    const VERSION_OPTIONS = [
        { value: '8.2', label: '8.2' },
        { value: '8.1', label: '8.1' },
        { value: '7', label: '7.0' },
        { value: '6.1', label: '6.1' },
        { value: '6.0', label: '6.0' },
        { value: '5.2', label: '5.2' },
        { value: '5.1', label: '5.1' },
        { value: 'niji 7', label: 'Niji 7' },
        { value: 'niji 6', label: 'Niji 6' },
        { value: 'niji 5', label: 'Niji 5' },
        { value: 'niji 4', label: 'Niji 4' }
    ];

    const RATIO_STEPS = ['1:2', '9:16', '2:3', '3:4', '4:5', '1:1', '5:4', '4:3', '3:2', '16:9', '21:9'];
    const AR_PRESETS = RATIO_STEPS;

    const MODE_TABS = [
        { id: 'imagine', label: 'Imagine' },
        { id: 'blend', label: 'Blend' },
        { id: 'describe', label: 'Describe' },
        { id: 'shorten', label: 'Shorten' },
        { id: 'edits', label: 'Edits' }
    ];

    let providersCache = [];
    let appState = null;
    const pollTimers = new Map();
    let toastTimer = null;

    function escapeHtml(str){
        return String(str == null ? '' : str).replace(/[&<>"']/g, s => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[s]));
    }
    const escapeAttr = escapeHtml;

    function displayMediaUrl(url){
        const raw = String(url || '').trim();
        if(!raw) return '';
        if(raw.startsWith('/') || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
        return `/api/media-proxy?url=${encodeURIComponent(raw)}`;
    }

    function filterMidjourneyProviders(list){
        return (Array.isArray(list) ? list : []).filter(p => {
            if(!p || p.enabled === false) return false;
            const base = String(p.base_url || '').toLowerCase();
            const proto = String(p.protocol || '').toLowerCase();
            return base.includes('soonstudio.ai') || proto === 'apimart' || base.includes('apimart.ai') || String(p.id || '').toLowerCase() === 'soonstudio';
        });
    }

    function defaultProviderId(providers){
        const list = filterMidjourneyProviders(providers);
        const soon = list.find(p => String(p.base_url || '').toLowerCase().includes('soonstudio.ai') || String(p.id || '').toLowerCase() === 'soonstudio');
        return (soon || list[0])?.id || '';
    }

    function isV8Version(version){
        const raw = String(version || '').trim().toLowerCase().replace(/\s+/g, '');
        return !raw.startsWith('niji') && (raw.startsWith('v8') || raw.startsWith('8'));
    }

    function isV7OrNewer(version){
        const raw = String(version || '').trim().toLowerCase().replace(/^v\s*/, '');
        if(raw.startsWith('niji')) return false;
        const n = parseFloat(raw);
        return Number.isFinite(n) && n >= 7;
    }

    function effectiveSpeed(speed, version){
        const sp = ['relax', 'fast', 'turbo'].includes(String(speed || '').toLowerCase()) ? String(speed).toLowerCase() : 'fast';
        if(isV8Version(version) && sp === 'turbo') return 'fast';
        return sp;
    }

    function activeRatioText(s){
        if(s?.aspectRatio === 'custom'){
            const c = String(s.customAr || '').trim();
            return /^\d{1,3}:\d{1,3}$/.test(c) ? c : '1:1';
        }
        return String(s?.aspectRatio || '4:3').trim() || '4:3';
    }

    function aspectOrientation(ar){
        const [w, h] = String(ar || '1:1').split(':').map(Number);
        if(!w || !h || w === h) return 'square';
        return w > h ? 'landscape' : 'portrait';
    }

    function aspectPreviewDims(ar){
        const [w, h] = String(ar || '1:1').split(':').map(Number);
        if(!w || !h) return { w: 68, h: 68, label: '1 : 1' };
        const scale = 82 / Math.max(w, h);
        return {
            w: Math.max(30, Math.min(84, Math.round(w * scale))),
            h: Math.max(30, Math.min(84, Math.round(h * scale))),
            label: `${w} : ${h}`
        };
    }

    function ratioSliderIndex(ar){
        const idx = RATIO_STEPS.indexOf(String(ar || '').trim());
        return idx >= 0 ? idx : RATIO_STEPS.indexOf('4:3');
    }

    function createDefaultState(providers = providersCache){
        return {
            providerId: defaultProviderId(providers),
            mode: 'imagine',
            speed: 'fast',
            version: '8.2',
            aspectRatio: '4:3',
            customAr: '',
            prompt: '',
            noPrompt: '',
            stylize: 100,
            chaos: 0,
            weird: 0,
            iw: '',
            ow: '',
            cw: '',
            sw: '',
            sv: 'off',
            srefCode: '',
            quality: '1',
            seed: '',
            repeat: 1,
            rawMode: false,
            tile: false,
            draft: false,
            hdMode: 'sd',
            personalization: '',
            blendDimensions: 'SQUARE',
            settingsOpen: true,
            refDrawerOpen: false,
            refImages: [],
            srefImages: [],
            orefImages: [],
            activeTasks: [],
            modalState: null,
            lightboxUrl: '',
            history: [],
            selectedHistoryId: '',
            historyFilter: 'all',
            lastError: ''
        };
    }

    function normalizeState(raw, providers = providersCache){
        const def = createDefaultState(providers);
        const s = { ...def, ...(raw && typeof raw === 'object' ? raw : {}) };
        if(!['imagine', 'blend', 'describe', 'shorten', 'edits'].includes(s.mode)) s.mode = 'imagine';
        if(!s.version) s.version = '8.2';
        s.speed = effectiveSpeed(s.speed, s.version);
        if(!s.aspectRatio) s.aspectRatio = '4:3';
        if(!Array.isArray(s.refImages)) s.refImages = [];
        if(!Array.isArray(s.srefImages)) s.srefImages = [];
        if(!Array.isArray(s.orefImages)) s.orefImages = [];
        if(!Array.isArray(s.activeTasks)) s.activeTasks = [];
        if(!Array.isArray(s.history)) s.history = [];
        const validProviders = filterMidjourneyProviders(providers);
        if(validProviders.length && !validProviders.some(p => p.id === s.providerId)){
            s.providerId = defaultProviderId(validProviders);
        }
        if(s.selectedHistoryId && !s.history.some(h => h.id === s.selectedHistoryId)){
            s.selectedHistoryId = s.history[0]?.id || '';
        }
        if(!s.selectedHistoryId && s.history.length){
            s.selectedHistoryId = s.history[0].id;
        }
        s.stylize = Number.isFinite(Number(s.stylize)) ? Number(s.stylize) : 100;
        s.chaos = Number.isFinite(Number(s.chaos)) ? Number(s.chaos) : 0;
        s.weird = Number.isFinite(Number(s.weird)) ? Number(s.weird) : 0;
        s.repeat = [1, 2, 4].includes(Number(s.repeat)) ? Number(s.repeat) : (Number(s.repeat) > 1 ? Number(s.repeat) : 1);
        if(!s.quality) s.quality = '1';
        if(!s.sv) s.sv = 'off';
        if(!s.blendDimensions) s.blendDimensions = 'SQUARE';
        if(typeof s.settingsOpen !== 'boolean') s.settingsOpen = s.history.length === 0;
        if(typeof s.refDrawerOpen !== 'boolean') s.refDrawerOpen = false;
        if(!['all', 'imagine', 'blend', 'describe', 'action'].includes(s.historyFilter)) s.historyFilter = 'all';
        return s;
    }

    function hasFlag(promptText, ...flags){
        return flags.some(fl => new RegExp(`(?:^|\\s)${fl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`, 'i').test(promptText));
    }

    function buildPreviewCommand(state){
        const s = state || createDefaultState();
        const speed = effectiveSpeed(s.speed, s.version);
        const mode = String(s.mode || 'imagine').toLowerCase();
        if(mode === 'blend') return `[Blend · ${s.blendDimensions || 'SQUARE'}]`;
        if(mode === 'describe') return '[Describe · 图片反推提示词]';

        const rawPrompt = String(s.prompt || '').trim();
        if(mode === 'shorten'){
            const parts = rawPrompt ? [rawPrompt] : ['<prompt>'];
            if(!hasFlag(rawPrompt, '--fast', '--relax', '--turbo')) parts.push(`--${speed}`);
            return parts.join(' ');
        }

        const parts = [rawPrompt || '<your prompt>'];
        const vStr = String(s.version || '8.2').trim().toLowerCase();
        const verFlag = vStr.startsWith('niji') ? `--niji ${vStr.replace(/^niji\s*/, '') || '7'}` : `--v ${vStr.replace(/^v\s*/, '') || '8.2'}`;
        const v7Plus = isV7OrNewer(s.version);
        const v8Plus = isV8Version(s.version);

        if(String(s.noPrompt || '').trim() && !hasFlag(rawPrompt, '--no')){
            parts.push(`--no ${String(s.noPrompt).trim()}`);
        }
        if((s.orefImages || []).length && !hasFlag(rawPrompt, '--oref', '--cref')){
            if(v7Plus){
                parts.push('--oref <uploaded>');
                if(s.ow !== '' && s.ow != null && !hasFlag(rawPrompt, '--ow')) parts.push(`--ow ${s.ow}`);
            } else {
                parts.push('--cref <uploaded>');
                if(s.cw !== '' && s.cw != null && !hasFlag(rawPrompt, '--cw')) parts.push(`--cw ${s.cw}`);
            }
        }
        const srefCode = String(s.srefCode || '').trim();
        if(((s.srefImages || []).length || srefCode) && !hasFlag(rawPrompt, '--sref')){
            const tokens = [];
            if((s.srefImages || []).length) tokens.push('<uploaded>');
            if(srefCode) tokens.push(srefCode);
            parts.push(`--sref ${tokens.join(' ')}`);
            if(s.sw !== '' && s.sw != null && !hasFlag(rawPrompt, '--sw')) parts.push(`--sw ${s.sw}`);
            if(s.sv && s.sv !== 'off' && !hasFlag(rawPrompt, '--sv')) parts.push(`--sv ${s.sv}`);
        }

        const ar = activeRatioText(s);
        if(mode !== 'edits' && /^\d{1,3}:\d{1,3}$/.test(ar) && !hasFlag(rawPrompt, '--ar', '--aspect')){
            parts.push(`--ar ${ar}`);
        }
        if(mode !== 'edits' && !hasFlag(rawPrompt, '--v', '--version', '--niji')){
            parts.push(verFlag);
        }
        if(Number(s.stylize) !== 100 && Number.isFinite(Number(s.stylize)) && !hasFlag(rawPrompt, '--s', '--stylize')){
            parts.push(`--stylize ${Math.max(0, Math.min(1000, Math.round(Number(s.stylize))))}`);
        }
        if(Number(s.chaos) > 0 && Number.isFinite(Number(s.chaos)) && !hasFlag(rawPrompt, '--c', '--chaos')){
            parts.push(`--chaos ${Math.max(0, Math.min(100, Math.round(Number(s.chaos))))}`);
        }
        if(Number(s.weird) > 0 && Number.isFinite(Number(s.weird)) && !hasFlag(rawPrompt, '--w', '--weird')){
            parts.push(`--weird ${Math.max(0, Math.min(3000, Math.round(Number(s.weird))))}`);
        }
        if((s.refImages || []).length && s.iw !== '' && s.iw != null && !hasFlag(rawPrompt, '--iw')){
            parts.push(`--iw ${s.iw}`);
        }
        if(s.quality && s.quality !== '1' && !hasFlag(rawPrompt, '--q', '--quality')){
            parts.push(`--q ${s.quality}`);
        }
        if(s.rawMode && !hasFlag(rawPrompt, '--raw', '--style')) parts.push('--raw');
        if(s.tile && !hasFlag(rawPrompt, '--tile')) parts.push('--tile');
        if(s.draft && v7Plus && !hasFlag(rawPrompt, '--draft')) parts.push('--draft');
        if(v8Plus && (s.hdMode === 'hd' || s.hdMode === 'sd') && !hasFlag(rawPrompt, '--hd', '--sd')) parts.push(`--${s.hdMode}`);
        if(s.seed !== '' && s.seed != null && /^\d+$/.test(String(s.seed).trim()) && !hasFlag(rawPrompt, '--seed')){
            parts.push(`--seed ${String(s.seed).trim()}`);
        }
        if(Number(s.repeat) > 1 && !hasFlag(rawPrompt, '--r', '--repeat')){
            parts.push(`--r ${Math.max(2, Math.min(40, Math.round(Number(s.repeat))))}`);
        }
        if(String(s.personalization || '').trim() && !hasFlag(rawPrompt, '--p', '--profile')){
            const p = String(s.personalization).trim();
            parts.push(['true', 'on', '1'].includes(p.toLowerCase()) ? '--p' : `--p ${p}`);
        }
        if(!hasFlag(rawPrompt, '--fast', '--relax', '--turbo')){
            parts.push(`--${speed}`);
        }
        return parts.join(' ');
    }

    function splitDescribePrompts(text){
        const raw = String(text || '').trim();
        if(!raw) return [];
        const lines = raw.split(/\n+/).map(l => l.replace(/^\s*(?:\d+[.)、]\s*|[^\w\s]\ufe0f?\s*)/, '').trim()).filter(Boolean);
        return lines.length ? lines : [raw];
    }

    function formatTimeLabel(ts){
        const n = Number(ts || 0);
        if(!n) return '';
        const d = new Date(n);
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
    }

    function buttonCategory(btn){
        const label = String(btn?.label || '').trim();
        if(/^U[1-4]$/i.test(label)) return 'upscale-pick';
        if(/^V[1-4]$/i.test(label)) return 'variation-pick';
        if(/^(?:🔄|reroll)/i.test(label) || btn?.emoji === '🔄') return 'reroll';
        return 'post';
    }

    function renderButtonsDock(entry){
        const buttons = Array.isArray(entry?.buttons) ? entry.buttons : [];
        if(!buttons.length) return '';
        const uBtns = [];
        const vBtns = [];
        const rerollBtns = [];
        const postBtns = [];
        buttons.forEach(btn => {
            const cat = buttonCategory(btn);
            if(cat === 'upscale-pick') uBtns.push(btn);
            else if(cat === 'variation-pick') vBtns.push(btn);
            else if(cat === 'reroll') rerollBtns.push(btn);
            else postBtns.push(btn);
        });
        const renderChip = btn => {
            const text = [btn.emoji, btn.label].filter(Boolean).join(' ').trim() || btn.customId;
            return `<button type="button" class="mj-action-chip" data-mj-action-custom="${escapeAttr(btn.customId)}" data-mj-action-label="${escapeAttr(text)}">${escapeHtml(text)}</button>`;
        };
        const rows = [];
        if(uBtns.length || rerollBtns.length){
            rows.push(`<div class="mj-action-row">${uBtns.map(renderChip).join('')}${rerollBtns.map(renderChip).join('')}</div>`);
        }
        if(vBtns.length){
            rows.push(`<div class="mj-action-row">${vBtns.map(renderChip).join('')}</div>`);
        }
        if(postBtns.length){
            rows.push(`<div class="mj-action-row">${postBtns.map(renderChip).join('')}</div>`);
        }
        return `<div class="mj-action-dock">${rows.join('')}</div>`;
    }

    function renderRefSlot(title, slotKey, items, maxCount, extraHtml=''){
        return `<div class="mj-ref-block" data-mj-drop-slot="${escapeAttr(slotKey)}">
            <div class="mj-ref-head">
                <span class="mj-ref-title">${escapeHtml(title)}</span>
                <span class="mj-ref-count">${items.length}/${maxCount}</span>
                ${extraHtml}
            </div>
            <div class="mj-ref-strip">
                ${items.map((item, idx) => `
                    <div class="mj-ref-thumb" title="${escapeAttr(item.name || item.url)}">
                        <img src="${escapeAttr(displayMediaUrl(item.url))}" alt="">
                        <button type="button" class="mj-ref-del" data-mj-remove-ref="${escapeAttr(slotKey)}" data-mj-ref-idx="${idx}" title="移除">×</button>
                    </div>
                `).join('')}
                ${items.length < maxCount ? `<button type="button" class="mj-ref-add" data-mj-add-ref="${escapeAttr(slotKey)}" title="点击上传或拖拽图片">+</button>` : ''}
            </div>
        </div>`;
    }

    function renderRefDrawerHtml(s, v7Plus){
        const totalRefs = (s.refImages?.length || 0) + (s.srefImages?.length || 0) + (s.orefImages?.length || 0);
        const forceOpen = ['blend', 'describe', 'edits'].includes(s.mode);
        if(!s.refDrawerOpen && !forceOpen) return '';

        if(s.mode === 'blend'){
            return `<div class="mj-ref-drawer">
                <div class="mj-ref-grid single">
                    ${renderRefSlot('多图融合 Blend (2–5 张)', 'refImages', s.refImages, 5, `
                        <div class="mj-seg-group">
                            <button type="button" class="mj-seg-btn ${s.blendDimensions === 'SQUARE' ? 'active' : ''}" data-mj-blend-dim="SQUARE">1:1 方形</button>
                            <button type="button" class="mj-seg-btn ${s.blendDimensions === 'PORTRAIT' ? 'active' : ''}" data-mj-blend-dim="PORTRAIT">2:3 纵向</button>
                            <button type="button" class="mj-seg-btn ${s.blendDimensions === 'LANDSCAPE' ? 'active' : ''}" data-mj-blend-dim="LANDSCAPE">3:2 横向</button>
                        </div>
                    `)}
                </div>
            </div>`;
        }
        if(s.mode === 'describe'){
            return `<div class="mj-ref-drawer">
                <div class="mj-ref-grid single">
                    ${renderRefSlot('反推图片提示词 Describe (1 张)', 'refImages', s.refImages.slice(0, 1), 1)}
                </div>
            </div>`;
        }
        if(s.mode === 'edits'){
            return `<div class="mj-ref-drawer">
                <div class="mj-ref-grid single">
                    ${renderRefSlot('编辑参考图 Edits (1–5 张)', 'refImages', s.refImages, 5)}
                </div>
            </div>`;
        }

        const iwInput = `<label class="mj-mini-num">--iw <input type="number" min="0" max="3" step="0.1" data-mj-field="iw" value="${escapeAttr(s.iw ?? '')}" placeholder="1"></label>`;
        const srefExtra = `
            <input type="text" class="mj-sref-code" data-mj-field="srefCode" value="${escapeAttr(s.srefCode || '')}" placeholder="--sref 代码/URL">
            <label class="mj-mini-num">--sw <input type="number" min="0" max="1000" step="10" data-mj-field="sw" value="${escapeAttr(s.sw ?? '')}" placeholder="100"></label>
            <select class="mj-clean-select" data-mj-field="sv" title="--sv 风格版本">
                <option value="off" ${s.sv === 'off' ? 'selected' : ''}>sv off</option>
                <option value="1" ${s.sv === '1' ? 'selected' : ''}>sv 1</option>
                <option value="2" ${s.sv === '2' ? 'selected' : ''}>sv 2</option>
                <option value="3" ${s.sv === '3' ? 'selected' : ''}>sv 3</option>
                <option value="4" ${s.sv === '4' ? 'selected' : ''}>sv 4</option>
                <option value="6" ${s.sv === '6' ? 'selected' : ''}>sv 6</option>
            </select>
        `;
        const orefLabel = v7Plus ? '主体参考 Oref' : '角色一致 Cref';
        const orefWeightFlag = v7Plus ? 'ow' : 'cw';
        const orefExtra = `<label class="mj-mini-num">--${orefWeightFlag} <input type="number" min="${v7Plus ? 1 : 0}" max="${v7Plus ? 1000 : 100}" step="5" data-mj-field="${orefWeightFlag}" value="${escapeAttr(s[orefWeightFlag] ?? '')}" placeholder="100"></label>`;
        return `<div class="mj-ref-drawer" data-mj-ref-count="${totalRefs}">
            <div class="mj-ref-grid">
                ${renderRefSlot('垫图 Image Prompts', 'refImages', s.refImages, 5, iwInput)}
                ${renderRefSlot('风格参考 Sref', 'srefImages', s.srefImages, 4, srefExtra)}
                ${renderRefSlot(orefLabel, 'orefImages', s.orefImages, 1, orefExtra)}
            </div>
        </div>`;
    }

    function renderSettingsPopoverHtml(s, list, v8, v7Plus){
        if(!s.settingsOpen || ['blend', 'describe'].includes(s.mode)) return '';

        const curAr = activeRatioText(s);
        const ori = aspectOrientation(curAr);
        const box = aspectPreviewDims(curAr);
        const ratioIdx = ratioSliderIndex(curAr);

        return `<div class="mj-settings-popover">
            <div class="mj-settings-grid">
                <div class="mj-card">
                    <div class="mj-card-head">
                        <span class="mj-card-title">图片比例</span>
                        <button type="button" class="mj-card-reset" data-mj-reset-ar>重置</button>
                    </div>
                    <div class="mj-ar-card-body">
                        <div class="mj-ar-preview-stage">
                            <div class="mj-ar-preview-rect" data-mj-ar-rect style="width:${box.w}px;height:${box.h}px">${escapeHtml(box.label)}</div>
                        </div>
                        <div class="mj-ar-right">
                            <div class="mj-seg-group">
                                <button type="button" class="mj-seg-btn ${ori === 'portrait' ? 'active' : ''}" data-mj-ori="portrait">纵向</button>
                                <button type="button" class="mj-seg-btn ${ori === 'square' ? 'active' : ''}" data-mj-ori="square">方形</button>
                                <button type="button" class="mj-seg-btn ${ori === 'landscape' ? 'active' : ''}" data-mj-ori="landscape">横向</button>
                            </div>
                            <input type="range" min="0" max="${RATIO_STEPS.length - 1}" step="1" class="mj-slider" data-mj-ratio-slider value="${ratioIdx}">
                            <div class="mj-ar-custom-row">
                                <span style="font-size:11px;color:var(--mj-muted)">自定义比例</span>
                                <input type="text" class="mj-ar-custom-input" data-mj-field="customArInput" value="${escapeAttr(s.aspectRatio === 'custom' ? (s.customAr || '') : '')}" placeholder="如 21:9">
                            </div>
                        </div>
                    </div>
                </div>

                <div class="mj-card">
                    <div class="mj-card-head">
                        <span class="mj-card-title">美学设置</span>
                        <button type="button" class="mj-card-reset" data-mj-reset-aes>重置</button>
                    </div>
                    <div class="mj-aes-list">
                        <label class="mj-aes-row">
                            <span class="mj-aes-label">风格化</span>
                            <input type="range" min="0" max="1000" step="10" class="mj-slider" data-mj-slider="stylize" value="${Number(s.stylize ?? 100)}">
                            <span class="mj-aes-val" data-mj-slider-val="stylize">${Number(s.stylize ?? 100)}</span>
                        </label>
                        <label class="mj-aes-row">
                            <span class="mj-aes-label">怪异化</span>
                            <input type="range" min="0" max="3000" step="50" class="mj-slider" data-mj-slider="weird" value="${Number(s.weird ?? 0)}">
                            <span class="mj-aes-val" data-mj-slider-val="weird">${Number(s.weird ?? 0)}</span>
                        </label>
                        <label class="mj-aes-row">
                            <span class="mj-aes-label">多样性</span>
                            <input type="range" min="0" max="100" step="5" class="mj-slider" data-mj-slider="chaos" value="${Number(s.chaos ?? 0)}">
                            <span class="mj-aes-val" data-mj-slider-val="chaos">${Number(s.chaos ?? 0)}</span>
                        </label>
                    </div>
                </div>

                <div class="mj-card">
                    <div class="mj-card-head">
                        <span class="mj-card-title">模型</span>
                    </div>
                    <div class="mj-kv-list">
                        <div class="mj-kv-row">
                            <span class="mj-kv-label">版本</span>
                            <div class="mj-kv-right">
                                ${v8 ? `<div class="mj-seg-group">
                                    <button type="button" class="mj-seg-btn ${s.hdMode === 'sd' ? 'active' : ''}" data-mj-hd="sd">SD</button>
                                    <button type="button" class="mj-seg-btn ${s.hdMode === 'hd' ? 'active' : ''}" data-mj-hd="hd">高清</button>
                                </div>` : ''}
                                <select class="mj-clean-select" data-mj-field="version" title="Midjourney 版本">
                                    ${VERSION_OPTIONS.map(v => `<option value="${escapeAttr(v.value)}" ${s.version === v.value ? 'selected' : ''}>${escapeHtml(v.label)}</option>`).join('')}
                                </select>
                            </div>
                        </div>
                        <div class="mj-kv-row">
                            <span class="mj-kv-label">模式</span>
                            <div class="mj-kv-right">
                                <div class="mj-seg-group">
                                    <button type="button" class="mj-seg-btn ${!s.rawMode ? 'active' : ''}" data-mj-raw="0">标准</button>
                                    <button type="button" class="mj-seg-btn ${s.rawMode ? 'active' : ''}" data-mj-raw="1">原始</button>
                                </div>
                            </div>
                        </div>
                        <div class="mj-kv-row">
                            <span class="mj-kv-label">特性开关</span>
                            <div class="mj-inline-flags">
                                <button type="button" class="mj-flag-chip ${s.tile ? 'active' : ''}" data-mj-toggle="tile">无缝 --tile</button>
                                ${v7Plus ? `<button type="button" class="mj-flag-chip ${s.draft ? 'active' : ''}" data-mj-toggle="draft">草稿 --draft</button>` : ''}
                            </div>
                        </div>
                    </div>
                </div>

                <div class="mj-card">
                    <div class="mj-card-head">
                        <span class="mj-card-title">更多设置</span>
                    </div>
                    <div class="mj-kv-list">
                        <div class="mj-kv-row">
                            <span class="mj-kv-label">速度</span>
                            <div class="mj-kv-right">
                                <div class="mj-seg-group">
                                    <button type="button" class="mj-seg-btn ${s.speed === 'relax' ? 'active' : ''}" data-mj-speed="relax">慢速</button>
                                    <button type="button" class="mj-seg-btn ${s.speed === 'fast' ? 'active' : ''}" data-mj-speed="fast">快速</button>
                                    <button type="button" class="mj-seg-btn ${s.speed === 'turbo' ? 'active' : ''}" data-mj-speed="turbo" ${v8 ? 'disabled title="V8 暂不支持极速"' : ''}>极速</button>
                                </div>
                            </div>
                        </div>
                        <div class="mj-kv-row">
                            <span class="mj-kv-label">重复 · 质量</span>
                            <div class="mj-kv-right">
                                <div class="mj-num-pill-group">
                                    ${[1, 2, 4].map(n => `<button type="button" class="mj-num-pill ${Number(s.repeat) === n ? 'active' : ''}" data-mj-repeat="${n}">${n}</button>`).join('')}
                                </div>
                                <select class="mj-clean-select" data-mj-field="quality" title="画质 --q">
                                    <option value="0.5" ${s.quality === '0.5' ? 'selected' : ''}>q 0.5</option>
                                    <option value="1" ${s.quality === '1' ? 'selected' : ''}>q 1</option>
                                    <option value="2" ${s.quality === '2' ? 'selected' : ''}>q 2</option>
                                    <option value="4" ${s.quality === '4' ? 'selected' : ''}>q 4</option>
                                </select>
                            </div>
                        </div>
                        <div class="mj-kv-row">
                            <div class="mj-adv-inline-inputs">
                                <input type="text" class="mj-tiny-input" data-mj-field="noPrompt" value="${escapeAttr(s.noPrompt || '')}" placeholder="--no 排除词">
                                <input type="number" min="0" max="4294967295" class="mj-tiny-input" data-mj-field="seed" value="${escapeAttr(s.seed ?? '')}" placeholder="--seed">
                                <select class="mj-clean-select" data-mj-field="providerId" title="中转平台">
                                    ${list.map(p => `<option value="${escapeAttr(p.id)}" ${p.id === s.providerId ? 'selected' : ''}>${escapeHtml(p.name || p.id)}</option>`).join('')}
                                </select>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>`;
    }

    function renderAppHtml(state, providers = providersCache){
        const s = normalizeState(state, providers);
        const list = filterMidjourneyProviders(providers);
        const v8 = isV8Version(s.version);
        const v7Plus = isV7OrNewer(s.version);
        const commandPreview = buildPreviewCommand(s);
        const totalRefs = (s.refImages?.length || 0) + (s.srefImages?.length || 0) + (s.orefImages?.length || 0);
        const refDrawerVisible = Boolean(s.refDrawerOpen || ['blend', 'describe', 'edits'].includes(s.mode));

        const selectedEntry = s.history.find(h => h.id === s.selectedHistoryId) || s.history[0] || null;
        const filteredHistory = s.historyFilter === 'all'
            ? s.history
            : s.history.filter(h => (h.mode || 'imagine') === s.historyFilter);

        const placeholder = s.mode === 'blend'
            ? 'Blend 模式：请在下方放入 2–5 张图片，点击开始融合…'
            : s.mode === 'describe'
            ? 'Describe 模式：请在下方放入 1 张图片反推提示词…'
            : s.mode === 'shorten'
            ? '输入较长的 Midjourney 提示词，按回车精简核心词汇…'
            : s.mode === 'edits'
            ? '上传参考图并输入编辑指令，按回车开始局部修改…'
            : '输入文本或拖拽图片，按回车键开始想象…';

        const subStripVisible = Boolean(String(s.prompt || '').trim() || totalRefs > 0 || s.mode !== 'imagine');

        const activeQueueHtml = s.activeTasks.length ? `<div class="mj-queue-list">
            ${s.activeTasks.map(task => {
                const pct = parseInt(String(task.progress || '0').replace(/[^\d]/g, ''), 10) || 10;
                return `<div class="mj-queue-card">
                    <div class="mj-spinner"></div>
                    <div class="mj-queue-meta">
                        <div class="mj-queue-title">
                            <span>${escapeHtml(task.actionLabel || 'MJ')} · ${escapeHtml(task.progress || '排队中')}</span>
                            <span class="mj-queue-prompt">${escapeHtml(task.prompt || task.taskId)}</span>
                        </div>
                        <div class="mj-progress-track"><div class="mj-progress-bar" style="width:${Math.min(100, Math.max(8, pct))}%"></div></div>
                    </div>
                    <button type="button" class="mj-mini-btn" data-mj-poll-task="${escapeAttr(task.taskId)}">刷新</button>
                    <button type="button" class="mj-mini-btn danger" data-mj-dismiss-task="${escapeAttr(task.taskId)}">移除</button>
                </div>`;
            }).join('')}
        </div>` : '';

        let heroHtml = '';
        if(selectedEntry?.images?.length){
            const mainUrl = selectedEntry.images[0];
            const splitTiles = Array.isArray(selectedEntry.splitImages) ? selectedEntry.splitImages : [];
            heroHtml = `<div class="mj-hero-card">
                <div class="mj-hero-layout">
                    <div class="mj-hero-stage">
                        <img src="${escapeAttr(displayMediaUrl(mainUrl))}" class="mj-hero-img" data-mj-lightbox="${escapeAttr(mainUrl)}" alt="Midjourney result">
                        <div class="mj-hero-badges">
                            ${selectedEntry.actionLabel ? `<span class="mj-pill-badge">${escapeHtml(selectedEntry.actionLabel)}</span>` : ''}
                            ${selectedEntry.speed ? `<span class="mj-pill-badge">${escapeHtml(String(selectedEntry.speed).toUpperCase())}</span>` : ''}
                            ${selectedEntry.seed ? `<span class="mj-pill-badge">Seed: ${escapeHtml(selectedEntry.seed)}</span>` : ''}
                        </div>
                    </div>
                    <div class="mj-hero-side">
                        ${selectedEntry.prompt ? `<div class="mj-hero-prompt-box">${escapeHtml(selectedEntry.prompt)}</div>` : ''}
                        ${renderButtonsDock(selectedEntry)}
                    </div>
                </div>
                <div class="mj-utility-bar">
                    <button type="button" class="mj-mini-btn" data-mj-split-grid="${escapeAttr(selectedEntry.id)}">拆分 4 图</button>
                    <button type="button" class="mj-mini-btn" data-mj-fetch-seed="${escapeAttr(selectedEntry.id)}">获取 Seed</button>
                    <button type="button" class="mj-mini-btn" data-mj-send-slot="refImages" data-mj-entry-url="${escapeAttr(mainUrl)}">设为垫图</button>
                    <button type="button" class="mj-mini-btn" data-mj-send-slot="srefImages" data-mj-entry-url="${escapeAttr(mainUrl)}">设为 Sref</button>
                    <button type="button" class="mj-mini-btn" data-mj-send-slot="orefImages" data-mj-entry-url="${escapeAttr(mainUrl)}">${v7Plus ? '设为 Oref' : '设为 Cref'}</button>
                    <button type="button" class="mj-mini-btn" data-mj-save-asset="${escapeAttr(mainUrl)}">存入素材库</button>
                    ${selectedEntry.snapshot ? `<button type="button" class="mj-mini-btn" data-mj-reuse="${escapeAttr(selectedEntry.id)}">复用参数</button>` : ''}
                    <button type="button" class="mj-mini-btn" data-mj-download="${escapeAttr(mainUrl)}">下载原图</button>
                    <button type="button" class="mj-mini-btn danger" data-mj-del-hist="${escapeAttr(selectedEntry.id)}">删除</button>
                </div>
                ${splitTiles.length ? `<div class="mj-split-grid">
                    ${splitTiles.map((url, idx) => `<div class="mj-split-tile">
                        <img src="${escapeAttr(displayMediaUrl(url))}" data-mj-lightbox="${escapeAttr(url)}" alt="Tile ${idx + 1}">
                        <div class="mj-split-tile-bar">
                            <span>#${idx + 1}</span>
                            <div class="mj-split-tile-btns">
                                <button type="button" class="mj-tiny-btn" data-mj-send-slot="refImages" data-mj-entry-url="${escapeAttr(url)}">垫图</button>
                                <button type="button" class="mj-tiny-btn" data-mj-save-asset="${escapeAttr(url)}">入库</button>
                                <button type="button" class="mj-tiny-btn" data-mj-download="${escapeAttr(url)}">下载</button>
                            </div>
                        </div>
                    </div>`).join('')}
                </div>` : ''}
            </div>`;
        } else if(selectedEntry?.text){
            const prompts = splitDescribePrompts(selectedEntry.text);
            heroHtml = `<div class="mj-hero-card">
                <div class="mj-kv-row">
                    <span class="mj-card-title">${escapeHtml(selectedEntry.actionLabel || 'DESCRIBE')} 文本结果</span>
                    <button type="button" class="mj-mini-btn danger" data-mj-del-hist="${escapeAttr(selectedEntry.id)}">删除</button>
                </div>
                <div class="mj-describe-list">
                    ${prompts.map(pt => `<div class="mj-describe-card">
                        <div class="mj-describe-text">${escapeHtml(pt)}</div>
                        <div class="mj-describe-actions">
                            <button type="button" class="mj-mini-btn" data-mj-use-prompt="${escapeAttr(pt)}">填入提示词</button>
                            <button type="button" class="mj-mini-btn" data-mj-copy-text="${escapeAttr(pt)}">复制</button>
                        </div>
                    </div>`).join('')}
                </div>
            </div>`;
        }

        const filterLabels = [
            { id: 'all', label: `全部 (${s.history.length})` },
            { id: 'imagine', label: 'Imagine' },
            { id: 'blend', label: 'Blend' },
            { id: 'describe', label: 'Describe' },
            { id: 'action', label: 'Actions' }
        ];

        const historyHtml = s.history.length ? `<div class="mj-history-section">
            <div class="mj-history-head">
                <div class="mj-history-filters">
                    ${filterLabels.map(f => `<button type="button" class="mj-filter-chip ${s.historyFilter === f.id ? 'active' : ''}" data-mj-hist-filter="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
                </div>
                <button type="button" class="mj-mini-btn danger" data-mj-clear-history>清空记录</button>
            </div>
            <div class="mj-history-grid">
                ${filteredHistory.map(item => {
                    const thumb = item.images?.[0] || '';
                    return `<button type="button" class="mj-history-card ${item.id === selectedEntry?.id ? 'active' : ''}" data-mj-select-hist="${escapeAttr(item.id)}">
                        <div class="mj-history-thumb">
                            ${thumb ? `<img src="${escapeAttr(displayMediaUrl(thumb))}" alt="" loading="lazy">` : `<div class="mj-history-txt-thumb">${escapeHtml(item.text || item.prompt || 'TEXT')}</div>`}
                            <span class="mj-history-tag">${escapeHtml(item.actionLabel || item.mode || 'MJ')}</span>
                        </div>
                        <div class="mj-history-meta">
                            <div class="mj-history-prompt">${escapeHtml(item.prompt || item.text || 'Midjourney 作品')}</div>
                            <div class="mj-history-time">${escapeHtml(formatTimeLabel(item.createdAt))}</div>
                        </div>
                    </button>`;
                }).join('')}
            </div>
        </div>` : '';

        const modalHtml = s.modalState ? `<div class="mj-modal-overlay">
            <div class="mj-modal-card">
                <div class="mj-modal-title">${escapeHtml(s.modalState.title || 'Midjourney 确认修改提示词')}</div>
                <textarea class="mj-modal-textarea" data-mj-modal-prompt rows="4" placeholder="编辑提交给 Midjourney 的提示词">${escapeHtml(s.modalState.prompt || '')}</textarea>
                <div class="mj-modal-mask-row">
                    <span style="font-size:11px;color:var(--mj-muted)">局部重绘遮罩（可选 · 白色区域为重绘范围）</span>
                    <div style="display:flex;gap:6px;">
                        <button type="button" class="mj-mini-btn" data-mj-modal-pick-mask>${s.modalState.maskImage ? '已选遮罩 · 更换' : '上传遮罩 PNG'}</button>
                        ${s.modalState.maskImage ? `<button type="button" class="mj-mini-btn danger" data-mj-modal-clear-mask>清除</button>` : ''}
                    </div>
                </div>
                <div class="mj-modal-actions">
                    <button type="button" class="mj-mini-btn" data-mj-modal-cancel>取消</button>
                    <button type="button" class="mj-submit-mini" data-mj-modal-submit>确认提交</button>
                </div>
            </div>
        </div>` : '';

        const lightboxHtml = s.lightboxUrl ? `<div class="mj-lightbox-overlay" data-mj-lightbox-close>
            <div class="mj-lightbox-card" onclick="event.stopPropagation()">
                <img src="${escapeAttr(displayMediaUrl(s.lightboxUrl))}" alt="Midjourney Preview">
                <div class="mj-lightbox-bar">
                    <button type="button" class="mj-mini-btn" data-mj-send-slot="refImages" data-mj-entry-url="${escapeAttr(s.lightboxUrl)}">设为垫图</button>
                    <button type="button" class="mj-mini-btn" data-mj-send-slot="srefImages" data-mj-entry-url="${escapeAttr(s.lightboxUrl)}">设为 Sref</button>
                    <button type="button" class="mj-mini-btn" data-mj-save-asset="${escapeAttr(s.lightboxUrl)}">存入素材库</button>
                    <button type="button" class="mj-mini-btn" data-mj-download="${escapeAttr(s.lightboxUrl)}">下载原图</button>
                    <button type="button" class="mj-submit-mini" data-mj-lightbox-close>关闭</button>
                </div>
            </div>
        </div>` : '';

        return `
            <div class="mj-top-shell">
                <div class="mj-imagine-bar" data-mj-bar-drop>
                    <button type="button" class="mj-bar-icon-btn ${refDrawerVisible ? 'active' : ''}" data-mj-toggle-refs title="垫图 / Sref 风格 / Oref 主体参考">
                        <svg width="18" height="18" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                            <rect x="3" y="4" width="15" height="15" rx="3"></rect>
                            <circle cx="8.5" cy="9.5" r="1.4"></circle>
                            <path d="M18 13l-3.5-3.5a2 2 0 0 0-2.8 0L4 17"></path>
                            <path d="M19 3v5M16.5 5.5h5"></path>
                        </svg>
                        ${totalRefs ? `<span class="mj-bar-badge">${totalRefs}</span>` : ''}
                    </button>

                    <textarea class="mj-bar-input" data-mj-field="prompt" rows="1" placeholder="${escapeAttr(placeholder)}" ${['blend', 'describe'].includes(s.mode) ? 'disabled' : ''}>${escapeHtml(s.prompt || '')}</textarea>

                    <div class="mj-bar-actions">
                        <select class="mj-mode-select" data-mj-field="mode" title="创作模式">
                            ${MODE_TABS.map(m => `<option value="${m.id}" ${s.mode === m.id ? 'selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}
                        </select>

                        <button type="button" class="mj-bar-icon-btn ${s.settingsOpen ? 'active' : ''}" data-mj-toggle-settings title="展开或收起参数面板">
                            <svg width="17" height="17" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="1.9" stroke-linecap="round">
                                <line x1="4" y1="6" x2="20" y2="6"></line>
                                <circle cx="9" cy="6" r="2" fill="currentColor"></circle>
                                <line x1="4" y1="12" x2="20" y2="12"></line>
                                <circle cx="15" cy="12" r="2" fill="currentColor"></circle>
                                <line x1="4" y1="18" x2="20" y2="18"></line>
                                <circle cx="10" cy="18" r="2" fill="currentColor"></circle>
                            </svg>
                        </button>

                        <span class="mj-bar-divider"></span>

                        <button type="button" class="mj-p-btn ${s.personalization ? 'active' : ''}" data-mj-toggle-p title="切换个性化配置 --p">P</button>

                        <button type="button" class="mj-bar-icon-btn ${s.speed === 'turbo' ? 'active' : ''}" data-mj-cycle-speed title="当前速度：${escapeAttr(s.speed.toUpperCase())}（点击切换）">
                            <svg width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
                            </svg>
                        </button>

                        <button type="button" class="mj-bar-send-btn" data-mj-submit ${!list.length ? 'disabled' : ''}>
                            <svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                <line x1="22" y1="2" x2="11" y2="13"></line>
                                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
                            </svg>
                            <span>生成</span>
                        </button>
                    </div>
                </div>

                ${subStripVisible ? `<div class="mj-bar-substrip">
                    <div class="mj-cmd-preview">
                        <code class="mj-cmd-code" data-mj-cmd-preview>${escapeHtml(commandPreview)}</code>
                        <button type="button" class="mj-tiny-btn" data-mj-copy-cmd>复制命令</button>
                    </div>
                </div>` : ''}

                ${!list.length ? `<div class="mj-no-provider-banner">请先前往左侧栏「API 设置」启用 SoonStudio 或 APIMart 并配置 API Key</div>` : ''}
                ${s.lastError ? `<div class="mj-error-banner">${escapeHtml(s.lastError)}</div>` : ''}

                ${renderRefDrawerHtml(s, v7Plus)}
                ${renderSettingsPopoverHtml(s, list, v8, v7Plus)}
            </div>

            ${(activeQueueHtml || heroHtml || historyHtml) ? `<div class="mj-feed-shell">
                ${activeQueueHtml}
                ${heroHtml}
                ${historyHtml}
            </div>` : ''}

            ${modalHtml}
            ${lightboxHtml}
        `;
    }

    function persistState(){
        if(!appState) return;
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                ...appState,
                lightboxUrl: ''
            }));
        } catch(e) {}
    }

    function showToast(msg){
        const el = global.document?.getElementById('mjToast');
        if(!el || !msg) return;
        el.textContent = String(msg);
        el.hidden = false;
        if(toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
    }

    function pickFilesAndUpload(accept='image/*', multiple=true){
        return new Promise(resolve => {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = accept;
            input.multiple = multiple;
            input.onchange = async () => {
                const files = Array.from(input.files || []);
                if(!files.length){ resolve([]); return; }
                resolve(await uploadLocalFiles(files));
            };
            input.click();
        });
    }

    async function uploadLocalFiles(files){
        const valid = (files || []).filter(f => f && String(f.type || '').startsWith('image/'));
        if(!valid.length) return [];
        const form = new FormData();
        valid.forEach(file => form.append('files', file, file.name || 'image.png'));
        try {
            const resp = await fetch('/api/ai/upload', { method: 'POST', body: form });
            if(!resp.ok) throw new Error(await resp.text() || '上传失败');
            const data = await resp.json();
            return Array.isArray(data.files) ? data.files : [];
        } catch(err){
            showToast(err.message || '图片上传失败');
            return [];
        }
    }

    function updateLiveCommandDom(){
        const root = document.getElementById('mjStudioApp');
        if(!root || !appState) return;
        const codeEl = root.querySelector('[data-mj-cmd-preview]');
        if(codeEl) codeEl.textContent = buildPreviewCommand(appState);
    }

    function updateLiveAspectDom(){
        const root = document.getElementById('mjStudioApp');
        if(!root || !appState) return;
        const curAr = activeRatioText(appState);
        const ori = aspectOrientation(curAr);
        const box = aspectPreviewDims(curAr);
        const rectEl = root.querySelector('[data-mj-ar-rect]');
        if(rectEl){
            rectEl.style.width = `${box.w}px`;
            rectEl.style.height = `${box.h}px`;
            rectEl.textContent = box.label;
        }
        root.querySelectorAll('[data-mj-ori]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mjOri === ori);
        });
        updateLiveCommandDom();
    }

    async function fetchProviders(){
        try {
            const resp = await fetch('/api/config', { cache: 'no-store' });
            const data = await resp.json();
            providersCache = Array.isArray(data.api_providers) ? data.api_providers : [];
            if(appState){
                appState = normalizeState(appState, providersCache);
                persistState();
                render();
            }
        } catch(e) {}
    }

    function stopPollingTask(taskId){
        const timer = pollTimers.get(taskId);
        if(timer) clearTimeout(timer);
        pollTimers.delete(taskId);
    }

    async function pollTaskOnce(taskId){
        const task = appState?.activeTasks?.find(t => t.taskId === taskId);
        if(!task) return true;
        const params = new URLSearchParams({
            provider_id: task.providerId || appState.providerId || '',
            speed: task.speed || appState.speed || 'fast',
            prompt: task.prompt || ''
        });
        const resp = await fetch(`/api/midjourney/tasks/${encodeURIComponent(taskId)}?${params.toString()}`, { cache: 'no-store' });
        const data = await resp.json().catch(() => ({}));
        if(!resp.ok) throw new Error(data.detail || `查询失败 (${resp.status})`);

        if(data.status === 'failed'){
            appState.activeTasks = appState.activeTasks.filter(t => t.taskId !== taskId);
            appState.lastError = data.error || 'Midjourney 任务失败';
            persistState();
            render();
            return true;
        }
        if(data.status === 'succeeded'){
            appState.activeTasks = appState.activeTasks.filter(t => t.taskId !== taskId);
            const entry = {
                id: `mjh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                taskId,
                speed: data.speed || task.speed,
                providerId: data.provider_id || task.providerId,
                mode: task.mode === 'action' ? 'action' : (task.mode || 'imagine'),
                actionLabel: task.actionLabel || 'IMAGINE',
                prompt: data.prompt_en || task.prompt || '',
                images: Array.isArray(data.images) ? data.images : [],
                buttons: Array.isArray(data.buttons) ? data.buttons : [],
                text: data.text || '',
                seed: '',
                splitImages: [],
                snapshot: task.snapshot || null,
                createdAt: Date.now()
            };
            appState.history.unshift(entry);
            if(appState.history.length > 80) appState.history.length = 80;
            appState.selectedHistoryId = entry.id;
            appState.lastError = '';
            persistState();
            render();
            return true;
        }

        task.progress = data.progress || task.progress || '';
        task.message = data.message || '生成中…';
        persistState();
        render();
        return false;
    }

    function startPollingTask(taskId){
        stopPollingTask(taskId);
        let transientErrors = 0;
        const tick = async () => {
            if(!appState?.activeTasks?.some(t => t.taskId === taskId)) return;
            try {
                const done = await pollTaskOnce(taskId);
                transientErrors = 0;
                if(done) return;
            } catch(err){
                transientErrors += 1;
                if(transientErrors < 5 && appState?.activeTasks?.some(t => t.taskId === taskId)){
                    pollTimers.set(taskId, setTimeout(tick, Math.min(8000, 2400 * transientErrors)));
                    return;
                }
                appState.activeTasks = appState.activeTasks.filter(t => t.taskId !== taskId);
                appState.lastError = err.message || 'Midjourney 轮询失败';
                persistState();
                render();
                return;
            }
            if(appState?.activeTasks?.some(t => t.taskId === taskId)){
                pollTimers.set(taskId, setTimeout(tick, 2400));
            }
        };
        pollTimers.set(taskId, setTimeout(tick, 1400));
    }

    async function submitMainTask(){
        if(!appState) return;
        const s = appState;
        const ar = activeRatioText(s);
        const speed = effectiveSpeed(s.speed, s.version);
        const providerId = s.providerId || defaultProviderId(providersCache);
        if(!providerId){
            showToast('请先在 API 设置启用 SoonStudio 或 APIMart');
            return;
        }
        const snapshot = {
            mode: s.mode,
            prompt: s.prompt,
            noPrompt: s.noPrompt,
            version: s.version,
            speed: s.speed,
            aspectRatio: s.aspectRatio,
            customAr: s.customAr,
            stylize: s.stylize,
            chaos: s.chaos,
            weird: s.weird,
            iw: s.iw,
            ow: s.ow,
            cw: s.cw,
            sw: s.sw,
            sv: s.sv,
            srefCode: s.srefCode,
            quality: s.quality,
            seed: s.seed,
            repeat: s.repeat,
            rawMode: s.rawMode,
            tile: s.tile,
            draft: s.draft,
            hdMode: s.hdMode,
            personalization: s.personalization
        };
        const body = {
            provider_id: providerId,
            mode: s.mode || 'imagine',
            prompt: String(s.prompt || '').trim(),
            size: ar,
            version: s.version || '8.2',
            speed,
            dimensions: s.blendDimensions || 'SQUARE',
            no_prompt: s.noPrompt || '',
            stylize: Number(s.stylize ?? 100),
            chaos: Number(s.chaos ?? 0),
            weird: Number(s.weird ?? 0),
            iw: s.iw !== '' && s.iw != null ? Number(s.iw) : null,
            ow: s.ow !== '' && s.ow != null ? Number(s.ow) : null,
            cw: s.cw !== '' && s.cw != null ? Number(s.cw) : null,
            sw: s.sw !== '' && s.sw != null ? Number(s.sw) : null,
            sv: s.sv || 'off',
            sref_code: s.srefCode || '',
            quality: s.quality || '1',
            seed: s.seed !== '' && s.seed != null && /^\d+$/.test(String(s.seed).trim()) ? Number(s.seed) : null,
            repeat: Number(s.repeat || 1),
            raw_mode: Boolean(s.rawMode),
            tile: Boolean(s.tile),
            draft: Boolean(s.draft),
            hd_mode: s.hdMode || '',
            personalization: s.personalization || '',
            reference_images: (s.refImages || []).map(r => ({ url: r.url, name: r.name || '', kind: 'image' })),
            sref_images: (s.srefImages || []).map(r => ({ url: r.url, name: r.name || '', kind: 'image' })),
            oref_images: (s.orefImages || []).map(r => ({ url: r.url, name: r.name || '', kind: 'image' }))
        };

        s.lastError = '';
        persistState();
        render();
        try {
            const resp = await fetch('/api/midjourney/submit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const data = await resp.json().catch(() => ({}));
            if(!resp.ok) throw new Error(data.detail || `提交失败 (${resp.status})`);
            if(data.needs_modal){
                s.modalState = {
                    taskId: data.task_id,
                    providerId: data.provider_id || providerId,
                    speed: data.speed || speed,
                    title: data.description || '请确认提示词',
                    prompt: body.prompt,
                    actionLabel: body.mode.toUpperCase(),
                    snapshot,
                    maskImage: null
                };
                persistState();
                render();
                return;
            }
            s.activeTasks.unshift({
                taskId: data.task_id,
                speed: data.speed || speed,
                providerId: data.provider_id || providerId,
                mode: body.mode,
                prompt: body.prompt,
                actionLabel: body.mode.toUpperCase(),
                progress: '0%',
                snapshot
            });
            s.settingsOpen = false;
            persistState();
            render();
            startPollingTask(data.task_id);
        } catch(err){
            s.lastError = err.message || '提交失败';
            persistState();
            render();
        }
    }

    async function runActionButton(customId, label){
        const entry = appState.history.find(h => h.id === appState.selectedHistoryId) || appState.history[0];
        if(!entry?.taskId){
            showToast('当前记录缺少 Midjourney 任务 ID');
            return;
        }
        const providerId = entry.providerId || appState.providerId || defaultProviderId(providersCache);
        const speed = entry.speed || appState.speed || 'fast';
        appState.lastError = '';
        persistState();
        render();
        try {
            const resp = await fetch('/api/midjourney/actions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    provider_id: providerId,
                    task_id: entry.taskId,
                    action: 'variation',
                    speed,
                    custom_id: customId
                })
            });
            const data = await resp.json().catch(() => ({}));
            if(!resp.ok) throw new Error(data.detail || `执行动作失败 (${resp.status})`);
            if(data.needs_modal){
                appState.modalState = {
                    taskId: data.task_id,
                    providerId: data.provider_id || providerId,
                    speed: data.speed || speed,
                    title: `${label || 'Remix / Region'} · 修改提示词或上传遮罩`,
                    prompt: entry.prompt || appState.prompt || '',
                    actionLabel: label || 'ACTION',
                    snapshot: entry.snapshot || null,
                    maskImage: null
                };
                persistState();
                render();
                return;
            }
            appState.activeTasks.unshift({
                taskId: data.task_id,
                speed: data.speed || speed,
                providerId: data.provider_id || providerId,
                mode: 'action',
                prompt: entry.prompt || '',
                actionLabel: label || 'ACTION',
                progress: '0%',
                snapshot: entry.snapshot || null
            });
            persistState();
            render();
            startPollingTask(data.task_id);
        } catch(err){
            appState.lastError = err.message || '执行动作失败';
            persistState();
            render();
        }
    }

    async function submitModal(){
        const modal = appState?.modalState;
        if(!modal?.taskId) return;
        const body = {
            provider_id: modal.providerId || appState.providerId || defaultProviderId(providersCache),
            task_id: modal.taskId,
            prompt: String(modal.prompt || '').trim(),
            speed: modal.speed || appState.speed || 'fast'
        };
        if(modal.maskImage?.url){
            body.mask_image = { url: modal.maskImage.url, name: modal.maskImage.name || 'mask.png', kind: 'image' };
        }
        try {
            const resp = await fetch('/api/midjourney/modal', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            const data = await resp.json().catch(() => ({}));
            if(!resp.ok) throw new Error(data.detail || `提交弹窗失败 (${resp.status})`);
            appState.modalState = null;
            appState.activeTasks.unshift({
                taskId: data.task_id,
                speed: data.speed || body.speed,
                providerId: data.provider_id || body.provider_id,
                mode: 'action',
                prompt: body.prompt,
                actionLabel: modal.actionLabel || 'MODAL',
                progress: '0%',
                snapshot: modal.snapshot || null
            });
            persistState();
            render();
            startPollingTask(data.task_id);
        } catch(err){
            appState.lastError = err.message || '弹窗提交失败';
            persistState();
            render();
        }
    }

    async function splitEntryGrid(entryId){
        const entry = appState.history.find(h => h.id === entryId);
        if(!entry?.images?.[0]) return;
        try {
            showToast('正在裁剪 2×2 四宫格…');
            const resp = await fetch('/api/midjourney/split-grid', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: entry.images[0], prompt: entry.prompt || 'midjourney' })
            });
            const data = await resp.json().catch(() => ({}));
            if(!resp.ok) throw new Error(data.detail || '拆分失败');
            if(Array.isArray(data.images) && data.images.length){
                entry.splitImages = data.images;
                persistState();
                render();
                showToast(`已拆分为 ${data.images.length} 张单图`);
            }
        } catch(err){
            showToast(err.message || '拆分 4 图失败');
        }
    }

    async function fetchEntrySeed(entryId){
        const entry = appState.history.find(h => h.id === entryId);
        if(!entry?.taskId) return;
        try {
            const params = new URLSearchParams({
                provider_id: entry.providerId || appState.providerId || '',
                speed: entry.speed || 'fast'
            });
            const resp = await fetch(`/api/midjourney/tasks/${encodeURIComponent(entry.taskId)}/seed?${params.toString()}`);
            const data = await resp.json().catch(() => ({}));
            if(!resp.ok) throw new Error(data.detail || '获取 Seed 失败');
            if(data.seed){
                entry.seed = String(data.seed);
                appState.seed = String(data.seed);
                persistState();
                render();
                showToast(`已获取 Seed: ${data.seed} 并填入参数`);
            }
        } catch(err){
            showToast(err.message || '获取 Seed 失败');
        }
    }

    async function saveImageToAssetLibrary(url){
        if(!url) return;
        try {
            const libData = await fetch('/api/asset-library').then(r => r.json());
            const fullLib = libData.library || {};
            const libs = Array.isArray(fullLib.libraries) ? fullLib.libraries : [fullLib];
            const targetLib = libs.find(l => l.id === fullLib.active_library_id) || libs[0];
            const cat = (targetLib?.categories || []).find(c => c.type === 'image' || !c.type);
            if(!cat){
                showToast('素材库中未找到图片分类，请先前往素材库创建分类');
                return;
            }
            const name = url.split('/').pop()?.split('?')[0] || 'midjourney.png';
            const resp = await fetch('/api/asset-library/items', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    library_id: targetLib.id || '',
                    category_id: cat.id,
                    url,
                    name
                })
            });
            const data = await resp.json().catch(() => ({}));
            if(!resp.ok) throw new Error(data.detail || '保存失败');
            showToast(`已存入素材库「${cat.name || '默认分类'}」`);
        } catch(err){
            showToast(err.message || '存入素材库失败');
        }
    }

    function downloadImage(url){
        if(!url) return;
        const name = (String(url).split('/').pop()?.split('?')[0]) || 'midjourney.png';
        const a = document.createElement('a');
        a.href = /^(https?:\/\/|\/output\/|\/assets\/|\/api\/storage-files\/)/i.test(String(url))
            ? `/api/download-output?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}`
            : displayMediaUrl(url);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
    }

    function addUrlToSlot(slotKey, url){
        if(!appState || !url) return;
        const limits = { refImages: 5, srefImages: 4, orefImages: 1 };
        const list = Array.isArray(appState[slotKey]) ? appState[slotKey] : [];
        const maxCount = limits[slotKey] || 5;
        if(list.some(it => it.url === url)){
            showToast('该图片已在对应参考槽位中');
            return;
        }
        if(slotKey === 'orefImages') appState[slotKey] = [{ url, name: 'midjourney.png', kind: 'image' }];
        else if(list.length >= maxCount){
            showToast(`该槽位最多支持 ${maxCount} 张参考图`);
            return;
        } else {
            list.push({ url, name: url.split('/').pop()?.split('?')[0] || 'midjourney.png', kind: 'image' });
            appState[slotKey] = list;
        }
        appState.mode = 'imagine';
        appState.refDrawerOpen = true;
        persistState();
        render();
        showToast(slotKey === 'refImages' ? '已设为垫图' : slotKey === 'srefImages' ? '已设为 Sref' : '已设为参考');
    }

    function bindEvents(root){
        root.querySelector('[data-mj-toggle-refs]')?.addEventListener('click', () => {
            appState.refDrawerOpen = !appState.refDrawerOpen;
            persistState();
            render();
        });

        root.querySelector('[data-mj-toggle-settings]')?.addEventListener('click', () => {
            appState.settingsOpen = !appState.settingsOpen;
            persistState();
            render();
        });

        root.querySelector('[data-mj-toggle-p]')?.addEventListener('click', () => {
            appState.personalization = appState.personalization ? '' : 'on';
            persistState();
            render();
            showToast(appState.personalization ? '已开启个性化 --p' : '已关闭个性化 --p');
        });

        root.querySelector('[data-mj-cycle-speed]')?.addEventListener('click', () => {
            const v8 = isV8Version(appState.version);
            const order = v8 ? ['relax', 'fast'] : ['relax', 'fast', 'turbo'];
            const next = order[(order.indexOf(appState.speed) + 1) % order.length];
            appState.speed = effectiveSpeed(next, appState.version);
            persistState();
            render();
            showToast(`速度模式：${appState.speed.toUpperCase()}`);
        });

        root.querySelectorAll('[data-mj-ori]').forEach(btn => {
            btn.addEventListener('click', () => {
                const ori = btn.dataset.mjOri;
                appState.aspectRatio = ori === 'portrait' ? '3:4' : ori === 'landscape' ? '4:3' : '1:1';
                appState.customAr = '';
                persistState();
                render();
            });
        });

        root.querySelector('[data-mj-ratio-slider]')?.addEventListener('input', e => {
            const idx = Math.max(0, Math.min(RATIO_STEPS.length - 1, Number(e.target.value)));
            appState.aspectRatio = RATIO_STEPS[idx] || '1:1';
            appState.customAr = '';
            const customEl = root.querySelector('[data-mj-field="customArInput"]');
            if(customEl) customEl.value = '';
            updateLiveAspectDom();
            persistState();
        });

        root.querySelector('[data-mj-reset-ar]')?.addEventListener('click', () => {
            appState.aspectRatio = '1:1';
            appState.customAr = '';
            persistState();
            render();
        });

        root.querySelector('[data-mj-reset-aes]')?.addEventListener('click', () => {
            appState.stylize = 100;
            appState.weird = 0;
            appState.chaos = 0;
            persistState();
            render();
        });

        root.querySelectorAll('[data-mj-hd]').forEach(btn => {
            btn.addEventListener('click', () => {
                const target = btn.dataset.mjHd || '';
                appState.hdMode = appState.hdMode === target ? '' : target;
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-raw]').forEach(btn => {
            btn.addEventListener('click', () => {
                appState.rawMode = btn.dataset.mjRaw === '1';
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-speed]').forEach(btn => {
            btn.addEventListener('click', () => {
                if(btn.disabled) return;
                appState.speed = effectiveSpeed(btn.dataset.mjSpeed, appState.version);
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-repeat]').forEach(btn => {
            btn.addEventListener('click', () => {
                appState.repeat = Number(btn.dataset.mjRepeat) || 1;
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-blend-dim]').forEach(btn => {
            btn.addEventListener('click', () => {
                appState.blendDimensions = btn.dataset.mjBlendDim || 'SQUARE';
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-toggle]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.dataset.mjToggle;
                if(!key) return;
                appState[key] = !appState[key];
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-field]').forEach(field => {
            const key = field.dataset.mjField;
            if(!key) return;
            if(key === 'customArInput'){
                field.addEventListener('input', () => {
                    const val = field.value.trim();
                    if(val){
                        appState.aspectRatio = 'custom';
                        appState.customAr = val;
                    } else {
                        appState.aspectRatio = '4:3';
                        appState.customAr = '';
                    }
                    updateLiveAspectDom();
                    persistState();
                });
                return;
            }
            const isTextInput = field.tagName === 'TEXTAREA' || (field.tagName === 'INPUT' && !['range', 'checkbox'].includes(field.type));
            if(isTextInput){
                field.addEventListener('input', () => {
                    const hadText = Boolean(root.querySelector('[data-mj-cmd-preview]'));
                    appState[key] = field.value;
                    if(field.tagName === 'TEXTAREA'){
                        field.style.height = 'auto';
                        field.style.height = `${Math.min(140, Math.max(32, field.scrollHeight))}px`;
                    }
                    persistState();
                    if(!hadText && String(field.value || '').trim()){
                        const selStart = field.selectionStart;
                        const selEnd = field.selectionEnd;
                        render();
                        const nextField = root.querySelector(`[data-mj-field="${key}"]`);
                        if(nextField){
                            nextField.focus();
                            try { nextField.setSelectionRange(selStart, selEnd); } catch(e) {}
                        }
                    } else {
                        updateLiveCommandDom();
                    }
                });
                if(field.tagName === 'TEXTAREA' && key === 'prompt'){
                    field.addEventListener('keydown', e => {
                        if(e.key === 'Enter' && !e.shiftKey && !e.isComposing){
                            e.preventDefault();
                            submitMainTask();
                        }
                    });
                }
            } else {
                field.addEventListener('change', () => {
                    appState[key] = field.value;
                    if(key === 'version') appState.speed = effectiveSpeed(appState.speed, appState.version);
                    if(key === 'mode' && ['blend', 'describe', 'edits'].includes(appState.mode)){
                        appState.refDrawerOpen = true;
                    }
                    persistState();
                    render();
                });
            }
        });

        root.querySelectorAll('[data-mj-slider]').forEach(slider => {
            const key = slider.dataset.mjSlider;
            if(!key) return;
            slider.addEventListener('input', () => {
                appState[key] = Number(slider.value);
                const valEl = root.querySelector(`[data-mj-slider-val="${key}"]`);
                if(valEl) valEl.textContent = String(slider.value);
                updateLiveCommandDom();
                persistState();
            });
        });

        const barDropEl = root.querySelector('[data-mj-bar-drop]');
        if(barDropEl){
            barDropEl.addEventListener('dragover', e => {
                e.preventDefault();
                barDropEl.classList.add('drag-over');
            });
            barDropEl.addEventListener('dragleave', () => barDropEl.classList.remove('drag-over'));
            barDropEl.addEventListener('drop', async e => {
                e.preventDefault();
                barDropEl.classList.remove('drag-over');
                const files = Array.from(e.dataTransfer?.files || []);
                if(!files.length) return;
                const uploaded = await uploadLocalFiles(files);
                if(!uploaded.length) return;
                appState.refImages = [...(appState.refImages || []), ...uploaded.map(u => ({ url: u.url, name: u.name || 'ref', kind: 'image' }))].slice(0, 5);
                appState.refDrawerOpen = true;
                persistState();
                render();
                showToast(`已添加 ${uploaded.length} 张图片`);
            });
        }

        root.querySelector('[data-mj-copy-cmd]')?.addEventListener('click', () => {
            const cmd = buildPreviewCommand(appState);
            navigator.clipboard?.writeText?.(cmd);
            showToast('已复制 Midjourney 命令');
        });

        root.querySelectorAll('[data-mj-add-ref]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const slotKey = btn.dataset.mjAddRef;
                const limits = { refImages: 5, srefImages: 4, orefImages: 1 };
                const uploaded = await pickFilesAndUpload('image/*', slotKey !== 'orefImages');
                if(!uploaded.length) return;
                const prev = Array.isArray(appState[slotKey]) ? appState[slotKey] : [];
                appState[slotKey] = slotKey === 'orefImages'
                    ? [{ url: uploaded[0].url, name: uploaded[0].name || 'oref', kind: 'image' }]
                    : [...prev, ...uploaded.map(u => ({ url: u.url, name: u.name || 'ref', kind: 'image' }))].slice(0, limits[slotKey] || 5);
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-remove-ref]').forEach(btn => {
            btn.addEventListener('click', () => {
                const slotKey = btn.dataset.mjRemoveRef;
                const idx = Number(btn.dataset.mjRefIdx);
                const list = Array.isArray(appState[slotKey]) ? appState[slotKey] : [];
                list.splice(idx, 1);
                appState[slotKey] = list;
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-drop-slot]').forEach(tray => {
            const slotKey = tray.dataset.mjDropSlot;
            tray.addEventListener('dragover', e => {
                e.preventDefault();
                tray.classList.add('drag-over');
            });
            tray.addEventListener('dragleave', () => tray.classList.remove('drag-over'));
            tray.addEventListener('drop', async e => {
                e.preventDefault();
                tray.classList.remove('drag-over');
                const files = Array.from(e.dataTransfer?.files || []);
                if(!files.length) return;
                const uploaded = await uploadLocalFiles(files);
                if(!uploaded.length) return;
                const limits = { refImages: 5, srefImages: 4, orefImages: 1 };
                const prev = Array.isArray(appState[slotKey]) ? appState[slotKey] : [];
                appState[slotKey] = slotKey === 'orefImages'
                    ? [{ url: uploaded[0].url, name: uploaded[0].name || 'oref', kind: 'image' }]
                    : [...prev, ...uploaded.map(u => ({ url: u.url, name: u.name || 'ref', kind: 'image' }))].slice(0, limits[slotKey] || 5);
                persistState();
                render();
            });
        });

        root.querySelector('[data-mj-submit]')?.addEventListener('click', submitMainTask);

        root.querySelectorAll('[data-mj-poll-task]').forEach(btn => {
            btn.addEventListener('click', () => pollTaskOnce(btn.dataset.mjPollTask).catch(err => showToast(err.message)));
        });

        root.querySelectorAll('[data-mj-dismiss-task]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tid = btn.dataset.mjDismissTask;
                stopPollingTask(tid);
                appState.activeTasks = appState.activeTasks.filter(t => t.taskId !== tid);
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-action-custom]').forEach(btn => {
            btn.addEventListener('click', () => runActionButton(btn.dataset.mjActionCustom, btn.dataset.mjActionLabel));
        });

        root.querySelectorAll('[data-mj-split-grid]').forEach(btn => {
            btn.addEventListener('click', () => splitEntryGrid(btn.dataset.mjSplitGrid));
        });

        root.querySelectorAll('[data-mj-fetch-seed]').forEach(btn => {
            btn.addEventListener('click', () => fetchEntrySeed(btn.dataset.mjFetchSeed));
        });

        root.querySelectorAll('[data-mj-send-slot]').forEach(btn => {
            btn.addEventListener('click', () => addUrlToSlot(btn.dataset.mjSendSlot, btn.dataset.mjEntryUrl));
        });

        root.querySelectorAll('[data-mj-save-asset]').forEach(btn => {
            btn.addEventListener('click', () => saveImageToAssetLibrary(btn.dataset.mjSaveAsset));
        });

        root.querySelectorAll('[data-mj-download]').forEach(btn => {
            btn.addEventListener('click', () => downloadImage(btn.dataset.mjDownload));
        });

        root.querySelectorAll('[data-mj-reuse]').forEach(btn => {
            btn.addEventListener('click', () => {
                const entry = appState.history.find(h => h.id === btn.dataset.mjReuse);
                if(!entry?.snapshot) return;
                appState = normalizeState({ ...appState, ...entry.snapshot, settingsOpen: true }, providersCache);
                persistState();
                render();
                showToast('已恢复该次生成参数');
            });
        });

        root.querySelectorAll('[data-mj-del-hist]').forEach(btn => {
            btn.addEventListener('click', () => {
                const hid = btn.dataset.mjDelHist;
                appState.history = appState.history.filter(h => h.id !== hid);
                if(appState.selectedHistoryId === hid){
                    appState.selectedHistoryId = appState.history[0]?.id || '';
                }
                persistState();
                render();
            });
        });

        root.querySelector('[data-mj-clear-history]')?.addEventListener('click', () => {
            appState.history = [];
            appState.selectedHistoryId = '';
            persistState();
            render();
        });

        root.querySelectorAll('[data-mj-hist-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                appState.historyFilter = btn.dataset.mjHistFilter || 'all';
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-select-hist]').forEach(card => {
            card.addEventListener('click', () => {
                appState.selectedHistoryId = card.dataset.mjSelectHist || '';
                persistState();
                render();
            });
        });

        root.querySelectorAll('[data-mj-use-prompt]').forEach(btn => {
            btn.addEventListener('click', () => {
                appState.mode = 'imagine';
                appState.prompt = btn.dataset.mjUsePrompt || '';
                persistState();
                render();
                showToast('已填入提示词框');
            });
        });

        root.querySelectorAll('[data-mj-copy-text]').forEach(btn => {
            btn.addEventListener('click', () => {
                navigator.clipboard?.writeText?.(btn.dataset.mjCopyText || '');
                showToast('已复制文本');
            });
        });

        root.querySelector('[data-mj-modal-prompt]')?.addEventListener('input', e => {
            if(appState.modalState) appState.modalState.prompt = e.target.value;
        });

        root.querySelector('[data-mj-modal-pick-mask]')?.addEventListener('click', async () => {
            const uploaded = await pickFilesAndUpload('image/*', false);
            if(uploaded[0] && appState.modalState){
                appState.modalState.maskImage = { url: uploaded[0].url, name: uploaded[0].name || 'mask.png', kind: 'image' };
                persistState();
                render();
            }
        });

        root.querySelector('[data-mj-modal-clear-mask]')?.addEventListener('click', () => {
            if(appState.modalState){
                appState.modalState.maskImage = null;
                persistState();
                render();
            }
        });

        root.querySelector('[data-mj-modal-cancel]')?.addEventListener('click', () => {
            appState.modalState = null;
            persistState();
            render();
        });

        root.querySelector('[data-mj-modal-submit]')?.addEventListener('click', submitModal);

        root.querySelectorAll('[data-mj-lightbox]').forEach(img => {
            img.addEventListener('click', () => {
                appState.lightboxUrl = img.dataset.mjLightbox || '';
                render();
            });
        });

        root.querySelectorAll('[data-mj-lightbox-close]').forEach(el => {
            el.addEventListener('click', () => {
                appState.lightboxUrl = '';
                render();
            });
        });
    }

    function render(){
        const root = global.document?.getElementById('mjStudioApp');
        if(!root || !appState) return;
        const active = global.document?.activeElement;
        const fieldKey = active?.closest?.('#mjStudioApp') ? active?.dataset?.mjField : '';
        const selStart = typeof active?.selectionStart === 'number' ? active.selectionStart : null;
        const selEnd = typeof active?.selectionEnd === 'number' ? active.selectionEnd : null;
        root.innerHTML = renderAppHtml(appState, providersCache);
        bindEvents(root);
        if(fieldKey){
            const nextField = root.querySelector(`[data-mj-field="${fieldKey}"]`);
            if(nextField && !nextField.disabled){
                nextField.focus();
                if(selStart !== null && selEnd !== null){
                    try { nextField.setSelectionRange(selStart, selEnd); } catch(e) {}
                }
            }
        }
    }

    async function init(){
        if(!global.document?.getElementById('mjStudioApp')) return;
        let saved = null;
        try {
            saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        } catch(e) {}
        appState = normalizeState(saved, providersCache);
        render();
        await fetchProviders();
        (appState.activeTasks || []).forEach(task => {
            if(task?.taskId) startPollingTask(task.taskId);
        });

        window.addEventListener('message', event => {
            if(event.data?.type === 'providers-changed'){
                fetchProviders();
            } else if(event.data?.type === 'studio-theme' && window.StudioTheme){
                window.StudioTheme.set(event.data.theme);
            }
        });

        try {
            const bc = new BroadcastChannel('studio-api');
            bc.onmessage = event => {
                if(event.data?.type === 'providers-changed') fetchProviders();
            };
        } catch(e) {}

        document.addEventListener('paste', async e => {
            const files = Array.from(e.clipboardData?.files || []).filter(f => String(f.type || '').startsWith('image/'));
            if(!files.length) return;
            e.preventDefault();
            const uploaded = await uploadLocalFiles(files);
            if(!uploaded.length) return;
            appState.refImages = [...(appState.refImages || []), ...uploaded.map(u => ({ url: u.url, name: u.name || 'pasted.png', kind: 'image' }))].slice(0, 5);
            appState.refDrawerOpen = true;
            persistState();
            render();
            showToast(`已粘贴 ${uploaded.length} 张参考图`);
        });

        document.addEventListener('keydown', e => {
            if(e.key === 'Escape' && appState?.lightboxUrl){
                appState.lightboxUrl = '';
                render();
            }
        });
    }

    if(typeof global.document !== 'undefined' && global.document?.addEventListener){
        if(global.document.readyState === 'loading'){
            global.document.addEventListener('DOMContentLoaded', init, { once: true });
        } else {
            init();
        }
    }

    global.MidjourneyStudio = {
        VERSION_OPTIONS,
        AR_PRESETS,
        RATIO_STEPS,
        MODE_TABS,
        filterMidjourneyProviders,
        createDefaultState,
        normalizeState,
        effectiveSpeed,
        aspectOrientation,
        aspectPreviewDims,
        buildPreviewCommand,
        splitDescribePrompts,
        renderAppHtml,
        init
    };
})(typeof window !== 'undefined' ? window : globalThis);
