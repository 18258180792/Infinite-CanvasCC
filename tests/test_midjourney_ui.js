const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const mjJs = fs.readFileSync(path.join(__dirname, '../static/js/midjourney-studio.js'), 'utf8');
const mjCss = fs.readFileSync(path.join(__dirname, '../static/css/midjourney-studio.css'), 'utf8');
const mjHtml = fs.readFileSync(path.join(__dirname, '../static/midjourney.html'), 'utf8');
const indexHtml = fs.readFileSync(path.join(__dirname, '../static/index.html'), 'utf8');
const commonI18n = fs.readFileSync(path.join(__dirname, '../static/js/i18n/common.js'), 'utf8');
const smartCanvasHtml = fs.readFileSync(path.join(__dirname, '../static/smart-canvas.html'), 'utf8');
const smartCanvasJs = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');

function createHarness(){
    const windowObj = {};
    const ctx = vm.createContext({
        window: windowObj,
        globalThis: windowObj,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        console,
        document: undefined
    });
    windowObj.window = windowObj;
    vm.runInContext(mjJs, ctx);
    return {
        MidjourneyStudio: windowObj.MidjourneyStudio,
        providers: [
            { id: 'soonstudio', name: 'SoonStudio', base_url: 'https://api.soonstudio.ai/v1', image_models: ['Midjourney'], enabled: true },
            { id: 'apimart', name: 'APIMart', protocol: 'apimart', base_url: 'https://api.apimart.ai', enabled: true },
            { id: 'other', name: 'Other', base_url: 'https://example.test/v1', enabled: true }
        ]
    };
}

test('MidjourneyStudio effectiveSpeed and aspect helpers behave as designed', () => {
    const { MidjourneyStudio } = createHarness();
    assert.equal(MidjourneyStudio.effectiveSpeed('turbo', '8.2'), 'fast');
    assert.equal(MidjourneyStudio.effectiveSpeed('turbo', '8.1'), 'fast');
    assert.equal(MidjourneyStudio.effectiveSpeed('relax', '8.2'), 'relax');
    assert.equal(MidjourneyStudio.effectiveSpeed('turbo', '7'), 'turbo');
    assert.equal(MidjourneyStudio.effectiveSpeed('turbo', '6.1'), 'turbo');
    assert.equal(MidjourneyStudio.effectiveSpeed('bad', '7'), 'fast');

    assert.equal(MidjourneyStudio.aspectOrientation('4:3'), 'landscape');
    assert.equal(MidjourneyStudio.aspectOrientation('1:1'), 'square');
    assert.equal(MidjourneyStudio.aspectOrientation('3:4'), 'portrait');
    const dims = MidjourneyStudio.aspectPreviewDims('4:3');
    assert.equal(dims.label, '4 : 3');
    assert.ok(dims.w > dims.h);
});

test('MidjourneyStudio buildPreviewCommand handles official parameters, versions, deduplication, and modes', () => {
    const { MidjourneyStudio } = createHarness();

    const cmdV7 = MidjourneyStudio.buildPreviewCommand({
        ...MidjourneyStudio.createDefaultState(),
        mode: 'imagine',
        prompt: 'cyberpunk botanical greenhouse',
        noPrompt: 'text, watermark',
        aspectRatio: 'custom',
        customAr: '21:9',
        version: '7',
        speed: 'turbo',
        hdMode: '',
        stylize: 250,
        chaos: 20,
        weird: 150,
        iw: '1.5',
        ow: '300',
        sw: '200',
        sv: '6',
        srefCode: '998877',
        refImages: [{ url: '/assets/r1.png' }],
        srefImages: [{ url: '/assets/s1.png' }],
        orefImages: [{ url: '/assets/o1.png' }],
        quality: '2',
        seed: '42',
        repeat: 4,
        rawMode: true,
        tile: true,
        draft: true,
        personalization: 'prof99'
    });

    for(const token of [
        'cyberpunk botanical greenhouse',
        '--no text, watermark',
        '--oref <uploaded>',
        '--ow 300',
        '--sref <uploaded> 998877',
        '--sw 200',
        '--sv 6',
        '--ar 21:9',
        '--v 7',
        '--stylize 250',
        '--chaos 20',
        '--weird 150',
        '--iw 1.5',
        '--q 2',
        '--raw',
        '--tile',
        '--draft',
        '--seed 42',
        '--r 4',
        '--p prof99',
        '--turbo'
    ]){
        assert.ok(cmdV7.includes(token), `Missing token "${token}" in: ${cmdV7}`);
    }

    const cmdV6 = MidjourneyStudio.buildPreviewCommand({
        ...MidjourneyStudio.createDefaultState(),
        prompt: 'portrait',
        version: '6.1',
        hdMode: '',
        orefImages: [{ url: '/assets/c1.png' }],
        cw: '80',
        draft: true
    });
    assert.ok(cmdV6.includes('--cref <uploaded>'));
    assert.ok(cmdV6.includes('--cw 80'));
    assert.ok(!cmdV6.includes('--oref'));
    assert.ok(!cmdV6.includes('--draft'));

    const cmdV8 = MidjourneyStudio.buildPreviewCommand({
        ...MidjourneyStudio.createDefaultState(),
        prompt: 'editorial sneaker',
        version: '8.2',
        speed: 'turbo',
        hdMode: 'hd'
    });
    assert.ok(cmdV8.includes('--v 8.2'));
    assert.ok(cmdV8.includes('--hd'));
    assert.ok(cmdV8.includes('--fast'));
    assert.ok(!cmdV8.includes('--turbo'));

    const dedup = MidjourneyStudio.buildPreviewCommand({
        ...MidjourneyStudio.createDefaultState(),
        prompt: 'lamp --ar 3:2 --v 6.0 --s 500 --relax',
        aspectRatio: '16:9',
        version: '7',
        hdMode: '',
        stylize: 250,
        speed: 'fast'
    });
    assert.equal(dedup.match(/--ar/g)?.length || 0, 1);
    assert.equal(dedup.match(/--v\b/g)?.length || 0, 1);
    assert.equal(dedup.match(/--(?:s|stylize)\b/g)?.length || 0, 1);
    assert.equal(dedup.match(/--(?:fast|relax|turbo)\b/g)?.length || 0, 1);

    assert.equal(MidjourneyStudio.buildPreviewCommand({ mode: 'blend', blendDimensions: 'PORTRAIT' }), '[Blend · PORTRAIT]');
    assert.equal(MidjourneyStudio.buildPreviewCommand({ mode: 'describe' }), '[Describe · 图片反推提示词]');
    assert.equal(MidjourneyStudio.buildPreviewCommand({ mode: 'shorten', prompt: 'long noisy prompt', speed: 'relax', version: '7' }), 'long noisy prompt --relax');
});

test('MidjourneyStudio renderAppHtml renders top floating Imagine bar, 2x2 settings popover, ref drawer, queue, buttons dock, split grid, and modal', () => {
    const { MidjourneyStudio, providers } = createHarness();
    const state = {
        ...MidjourneyStudio.createDefaultState(providers),
        version: '8.2',
        speed: 'fast',
        aspectRatio: '4:3',
        settingsOpen: true,
        refDrawerOpen: true,
        activeTasks: [{ taskId: 'mj-q-1', progress: '40%', prompt: 'running job', actionLabel: 'IMAGINE' }],
        history: [{
            id: 'mjh_1',
            taskId: 'mj-task-1',
            speed: 'fast',
            providerId: 'soonstudio',
            mode: 'imagine',
            actionLabel: 'IMAGINE',
            prompt: 'ceramic bowl',
            seed: '777',
            images: ['/assets/output/mj_grid.png'],
            splitImages: [
                '/assets/output/t1.png',
                '/assets/output/t2.png',
                '/assets/output/t3.png',
                '/assets/output/t4.png'
            ],
            buttons: [
                { customId: 'MJ::JOB::upsample::1::hash', label: 'U1', emoji: '' },
                { customId: 'MJ::JOB::variation::1::hash', label: 'V1', emoji: '' },
                { customId: 'MJ::JOB::reroll::0::hash::SOLO', label: '', emoji: '🔄' },
                { customId: 'MJ::Inpaint::1::hash::SOLO', label: 'Vary (Region)', emoji: '🖌️' }
            ],
            snapshot: { prompt: 'ceramic bowl', version: '8.2' },
            createdAt: 1797300000000
        }],
        selectedHistoryId: 'mjh_1',
        modalState: {
            taskId: 'mj-modal-1',
            title: 'Vary (Region)',
            prompt: 'revised prompt'
        }
    };

    const html = MidjourneyStudio.renderAppHtml(state, providers);
    for(const token of [
        'class="mj-imagine-bar"',
        'data-mj-toggle-refs',
        'data-mj-toggle-settings',
        'data-mj-toggle-p',
        'data-mj-cycle-speed',
        'class="mj-settings-popover"',
        'data-mj-ar-rect',
        '4 : 3',
        'data-mj-ori="portrait"',
        'data-mj-ori="square"',
        'data-mj-ori="landscape"',
        'data-mj-ratio-slider',
        'data-mj-slider="stylize"',
        'data-mj-slider="weird"',
        'data-mj-slider="chaos"',
        'data-mj-hd="sd"',
        'data-mj-hd="hd"',
        'data-mj-raw="0"',
        'data-mj-raw="1"',
        'data-mj-speed="turbo" disabled',
        'data-mj-repeat="1"',
        'data-mj-repeat="2"',
        'data-mj-repeat="4"',
        'class="mj-ref-drawer"',
        'data-mj-poll-task="mj-q-1"',
        'Seed: 777',
        'data-mj-action-custom="MJ::JOB::upsample::1::hash"',
        'data-mj-action-custom="MJ::Inpaint::1::hash::SOLO"',
        'data-mj-split-grid="mjh_1"',
        'data-mj-fetch-seed="mjh_1"',
        'data-mj-send-slot="refImages"',
        'data-mj-send-slot="srefImages"',
        'data-mj-save-asset="/assets/output/mj_grid.png"',
        'class="mj-split-grid"',
        'data-mj-select-hist="mjh_1"',
        'class="mj-modal-overlay"',
        'data-mj-modal-submit'
    ]){
        assert.ok(html.includes(token), `Rendered standalone HTML missing "${token}"`);
    }
    assert.ok(!html.includes('https://example.test/v1'), 'Non-MJ provider should be filtered out');
});

test('Top-level sidebar hosts standalone Midjourney entry and canvas node hooks are removed', () => {
    assert.ok(indexHtml.includes("onclick=\"switchUI(this, 'midjourney')\""));
    assert.ok(indexHtml.includes('data-i18n="nav.midjourney"'));
    assert.ok(indexHtml.includes('<iframe id="frame-midjourney" data-src="/static/midjourney.html?v='));
    assert.ok(indexHtml.includes("'online','midjourney','gpt-chat','canvas'"));
    assert.ok(commonI18n.includes('"nav.midjourney"'));

    assert.ok(mjHtml.includes('/static/css/midjourney-studio.css?v='));
    assert.ok(mjHtml.includes('/static/js/midjourney-studio.js?v='));
    assert.ok(mjCss.includes('.mj-settings-popover'));
    assert.ok(mjCss.includes('.mj-imagine-bar'));

    // Canvas must NOT contain smart-midjourney node integration or deleted canvas files
    assert.ok(!smartCanvasHtml.includes('smart-canvas-midjourney'));
    assert.ok(!smartCanvasHtml.includes('data-dock-create="midjourney"'));
    assert.ok(!smartCanvasHtml.includes('data-create-type="midjourney"'));
    assert.ok(!smartCanvasJs.includes('smart-midjourney'));
    assert.ok(!smartCanvasJs.includes('SmartMidjourneyHost'));
    assert.ok(!fs.existsSync(path.join(__dirname, '../static/js/smart-canvas-midjourney.js')));
    assert.ok(!fs.existsSync(path.join(__dirname, '../static/css/smart-canvas-midjourney.css')));
});
