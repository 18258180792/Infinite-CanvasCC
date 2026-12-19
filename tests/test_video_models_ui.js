const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const smartCanvasSrc = fs.readFileSync(path.join(__dirname, '../static/js/smart-canvas.js'), 'utf8');
const smartCanvasHtml = fs.readFileSync(path.join(__dirname, '../static/smart-canvas.html'), 'utf8');

function extractBlock(startMarker, endMarker){
    const start = smartCanvasSrc.indexOf(startMarker);
    assert.notEqual(start, -1, 'Missing start marker: ' + startMarker);
    const end = smartCanvasSrc.indexOf(endMarker, start);
    assert.notEqual(end, -1, 'Missing end marker: ' + endMarker);
    return smartCanvasSrc.slice(start, end);
}

function createHarness(initialSettings = {}){
    const providers = [
        {
            id: 'grsai',
            name: 'Grsai API',
            video_models: ['happywan', 'minimax-h3', 'wan-3.0'],
            model_names: {},
        },
        {
            id: 'soonstudio',
            name: 'SoonStudio',
            video_models: [
                'klingai:kling-video@4.0',
                'klingai:kling-video@o3-pro',
                'alibaba:happywan@0',
                'bytedance/seedance-2.5-flash',
            ],
            model_names: {
                'klingai:kling-video@4.0': 'Kling 4.0',
                'alibaba:happywan@0': 'HappyWan',
                'bytedance/seedance-2.5-flash': 'Seedance 2.5 Flash',
            },
        },
    ];
    const ctx = vm.createContext({
        providers,
        videoApiProviders: () => providers,
        providerVideoModels: (p) => (p && Array.isArray(p.video_models)) ? p.video_models : [],
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        tr: k => k,
        videoProviderHasReadyModels: () => true,
        settings: Object.assign({
            videoProvider: 'soonstudio',
            videoModel: 'alibaba:happywan@0',
            videoDuration: 5,
            videoResolution: '720p',
            videoAspectRatio: '16:9',
        }, initialSettings),
    });

    const block = extractBlock('function videoProviderById(', 'function optionHtml(');
    vm.runInContext(block, ctx);
    return ctx;
}

test('videoModelDisplayLabel uses friendly labels for SoonStudio and preserves raw model IDs in data attributes', () => {
    const ctx = createHarness();
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'klingai:kling-video@4.0'), 'Kling 4.0');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'klingai:kling-video@o3-pro'), 'Kling 3.0 Omni Pro');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'alibaba:happywan@0'), 'HappyWan');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'bytedance/seedance-2.5-flash'), 'Seedance 2.5 Flash');
    assert.equal(ctx.videoModelDisplayLabel('grsai', 'happywan'), 'happywan');
    assert.equal(ctx.videoModelDisplayLabel('grsai', 'minimax-h3'), 'minimax-h3');
    assert.equal(ctx.videoModelDisplayLabel('grsai', 'wan-3.0'), 'wan-3.0');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'klingai:kling-video@3-omni'), 'klingai:kling-video@3-omni');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio', 'klingai:kling-video@4.5-preview'), 'klingai:kling-video@4.5-preview');
    assert.equal(smartCanvasSrc.includes('klingai:kling-video@3-omni'), false);
    assert.equal(smartCanvasSrc.includes('klingai:kling-video@4.5-preview'), false);

    const html = ctx.renderVideoModelControl([
        'klingai:kling-video@4.0',
        'klingai:kling-video@o3-pro',
        'alibaba:happywan@0',
        'bytedance/seedance-2.5-flash',
    ]);
    assert.match(html, /data-smart-value="klingai:kling-video@4\.0"[^>]*><span>Kling 4\.0<\/span></);
    assert.match(html, /data-smart-value="klingai:kling-video@o3-pro"[^>]*><span>Kling 3\.0 Omni Pro<\/span></);
    assert.match(html, /data-smart-value="alibaba:happywan@0"[^>]*><span>HappyWan<\/span></);
    assert.match(html, /data-smart-value="bytedance\/seedance-2\.5-flash"[^>]*><span>Seedance 2\.5 Flash<\/span></);
});

test('renderVideoResolutionControl shows model-specific resolutions and clears unsupported values', () => {
    // minimax-h3 -> 480p / 768p / 1080p (<=10s), clears 720p if selected
    const ctxMm = createHarness({
        videoProvider: 'grsai',
        videoModel: 'minimax-h3',
        videoResolution: '720p',
    });
    const mmHtml = ctxMm.renderVideoResolutionControl();
    assert.equal(ctxMm.settings.videoResolution, '');
    assert.match(mmHtml, /data-smart-value="480p"/);
    assert.match(mmHtml, /data-smart-value="768p"/);
    assert.match(mmHtml, /data-smart-value="1080p"/);
    assert.doesNotMatch(mmHtml, /data-smart-value="720p"/);

    // HappyWan (SoonStudio & Grsai) -> 自动 (720P), 480p, 720p, 1080p
    const ctxSoonHw = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'alibaba:happywan@0',
        videoResolution: '',
    });
    const soonHwHtml = ctxSoonHw.renderVideoResolutionControl();
    assert.match(soonHwHtml, /自动 \(720P\)/);
    assert.match(soonHwHtml, /data-smart-value="480p"/);
    assert.match(soonHwHtml, /data-smart-value="720p"/);
    assert.match(soonHwHtml, /data-smart-value="1080p"/);

    const ctxGrsaiHw = createHarness({
        videoProvider: 'grsai',
        videoModel: 'happywan',
        videoResolution: '',
    });
    const grsaiHwHtml = ctxGrsaiHw.renderVideoResolutionControl();
    assert.match(grsaiHwHtml, /自动 \(720P\)/);

    // Kling 4.0 -> 720p / 1080p / 4k (clears 480p if selected)
    const ctxKling = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@4.0',
        videoResolution: '480p',
    });
    const klingHtml = ctxKling.renderVideoResolutionControl();
    assert.equal(ctxKling.settings.videoResolution, '');
    assert.match(klingHtml, /data-smart-value="720p"/);
    assert.match(klingHtml, /data-smart-value="1080p"/);
    assert.match(klingHtml, /data-smart-value="4k"/);
    assert.doesNotMatch(klingHtml, /data-smart-value="480p"/);

    // Grsai wan-3.0 -> 自动 (720P), 480p, 720p, 1080p
    const ctxWan3 = createHarness({
        videoProvider: 'grsai',
        videoModel: 'wan-3.0',
        videoResolution: '',
    });
    const wan3Html = ctxWan3.renderVideoResolutionControl();
    assert.match(wan3Html, /自动 \(720P\)/);
    assert.match(wan3Html, /data-smart-value="480p"/);
    assert.match(wan3Html, /data-smart-value="1080p"/);

    // Seedance 2.5 Flash -> 480p / 720p (no 1080p)
    const ctxSeedance = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'bytedance/seedance-2.5-flash',
        videoResolution: '1080p',
    });
    const sdHtml = ctxSeedance.renderVideoResolutionControl();
    assert.equal(ctxSeedance.settings.videoResolution, '');
    assert.match(sdHtml, /data-smart-value="480p"/);
    assert.match(sdHtml, /data-smart-value="720p"/);
    assert.doesNotMatch(sdHtml, /data-smart-value="1080p"/);
});

test('videoModelDurationSpec & renderVideoDurationControl clamp duration limits per model and resolution', () => {
    // minimax-h3 1080p -> max 10s
    const ctxMm1080 = createHarness({
        videoProvider: 'grsai',
        videoModel: 'minimax-h3',
        videoResolution: '1080p',
        videoDuration: 15,
    });
    const mmHtml = ctxMm1080.renderVideoDurationControl();
    assert.equal(ctxMm1080.settings.videoDuration, 10);
    assert.match(mmHtml, /min="1" max="10"/);

    // happywan -> 2..45s
    const ctxHw = createHarness({
        videoProvider: 'grsai',
        videoModel: 'happywan',
        videoDuration: 45,
    });
    const hwHtml = ctxHw.renderVideoDurationControl();
    assert.equal(ctxHw.settings.videoDuration, 45);
    assert.match(hwHtml, /min="2" max="45"/);
    assert.match(hwHtml, /data-smart-value="45"/);

    // kling o3-pro -> 3..15s; wan-3.0 -> 2..30s
    const ctxKl = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@o3-pro',
        videoDuration: 1,
    });
    const klHtml = ctxKl.renderVideoDurationControl();
    assert.equal(ctxKl.settings.videoDuration, 3);
    assert.match(klHtml, /min="3" max="15"/);

    const ctxWan3Dur = createHarness({
        videoProvider: 'grsai',
        videoModel: 'wan-3.0',
        videoDuration: 40,
    });
    const wan3DurHtml = ctxWan3Dur.renderVideoDurationControl();
    assert.equal(ctxWan3Dur.settings.videoDuration, 30);
    assert.match(wan3DurHtml, /min="2" max="30"/);

    // seedance-2.5-flash -> 4..30s
    const ctxSd = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'bytedance/seedance-2.5-flash',
        videoDuration: 30,
    });
    const sdHtml = ctxSd.renderVideoDurationControl();
    assert.equal(ctxSd.settings.videoDuration, 30);
    assert.match(sdHtml, /min="4" max="30"/);
});

test('smart-canvas.html bumps smart-canvas.js cache version and runApiVideoGeneration uses durSpec & happywan 10 / seedance-2.5 5 audios', () => {
    assert.match(smartCanvasHtml, /smart-canvas\.js\?v=[0-9.]+/);
    assert.match(smartCanvasSrc, /videoModelDurationSpec\(runSettings\.videoModel,\s*runSettings\.videoResolution,\s*runSettings\.videoProvider\)/);
    assert.match(smartCanvasSrc, /happywan\/i\.test\(runSettings\.videoModel \|\| ''\) \? 10 : \(\/seedance-2\\\.5\|wan-3\/i\.test\(runSettings\.videoModel \|\| ''\) \? 5 : 3\)/);
    assert.match(smartCanvasSrc, /function renderApiVideoParams\(\)[\s\S]*?renderVideoCapabilityToggles\(settings\.videoProvider,\s*settings\.videoModel\)/);
    assert.match(smartCanvasSrc, /function renderVolcengineVideoParams\(\)[\s\S]*?renderVideoCapabilityToggles\('volcengine',\s*settings\.videoModel\)/);
    assert.match(smartCanvasSrc, /const caps = videoModelCapabilities\(runSettings\.videoProvider \|\| 'comfly',\s*runSettings\.videoModel \|\| 'veo3-fast'\)/);
    assert.match(smartCanvasSrc, /payload\.generate_audio = Boolean\(runSettings\.videoGenerateAudio\);/);
});

test('videoModelCapabilities and renderVideoCapabilityToggles adapt switches per provider and model', () => {
    const ctx = createHarness();

    // SoonStudio Kling 3.0 Pro (Runware generic) -> 生成音频 + 全能参考 + 首尾帧
    const klingCaps = ctx.videoModelCapabilities('soonstudio', 'klingai:kling-video@3-pro');
    assert.equal(klingCaps.frameRoles, true);
    assert.equal(klingCaps.generateAudio, true);
    assert.equal(klingCaps.enhancePrompt, false);
    assert.equal(klingCaps.enableUpsample, false);
    assert.equal(klingCaps.multimodal, true);
    assert.equal(klingCaps.cameraFixed, false);
    assert.equal(klingCaps.watermark, false);
    assert.equal(klingCaps.trustedAsset, false);
    const klingToggles = ctx.renderVideoCapabilityToggles('soonstudio', 'klingai:kling-video@3-pro');
    assert.match(klingToggles, /videoUseFrameRoles/);
    assert.match(klingToggles, /videoGenerateAudio/);
    assert.match(klingToggles, /videoMultimodal/);
    assert.doesNotMatch(klingToggles, /videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoTrustedAsset/);

    // SoonStudio non-Runware kling-4.0 -> v1_videos route & capabilities
    assert.equal(ctx.soonStudioVideoRouteForUi('soonstudio', 'kling-4.0'), 'v1_videos');
    const k4DefaultCaps = ctx.videoModelCapabilities('soonstudio', 'kling-4.0');
    assert.equal(k4DefaultCaps.generateAudio, true);
    assert.equal(k4DefaultCaps.supportsVideoInput, true);
    assert.equal(k4DefaultCaps.supportsAudioInput, false);

    // SoonStudio HappyWan -> 生成音频 + 全能参考 + 首尾帧
    const soonHwToggles = ctx.renderVideoCapabilityToggles('soonstudio', 'alibaba:happywan@0');
    assert.match(soonHwToggles, /videoGenerateAudio/);
    assert.match(soonHwToggles, /videoMultimodal/);
    assert.match(soonHwToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(soonHwToggles, /videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoTrustedAsset/);

    // SoonStudio Kling 4.0 & 4.0 Flash -> 全能参考 + 首尾帧 (Runware Kling 4.0 不支持 generateAudio)
    const k4Caps = ctx.videoModelCapabilities('soonstudio-runware', 'klingai:kling-video@4.0');
    assert.equal(k4Caps.generateAudio, false);
    assert.equal(k4Caps.multimodal, true);
    assert.equal(k4Caps.frameRoles, true);
    assert.equal(ctx.videoModelDisplayLabel('soonstudio-runware', 'klingai:kling-video@4.0'), 'Kling 4.0');
    assert.equal(ctx.videoModelDisplayLabel('soonstudio-runware', 'klingai:kling-video@4.0-flash'), 'Kling 4.0 Flash');

    const k4Dur = ctx.videoModelDurationSpec('klingai:kling-video@4.0');
    assert.deepEqual([k4Dur.min, k4Dur.max], [3, 30]);
    const k4FlashDur = ctx.videoModelDurationSpec('klingai:kling-video@4.0-flash');
    assert.deepEqual([k4FlashDur.min, k4FlashDur.max], [3, 20]);
    const k4ResOpts = Array.from(ctx.videoModelResolutionOptions('klingai:kling-video@4.0'));
    assert.deepEqual(k4ResOpts.map(x => x[0]), ['', '720p', '1080p', '4k']);
    assert.equal(k4ResOpts[3][1], '4K');
    const k4FlashRes = Array.from(ctx.videoModelResolutionOptions('klingai:kling-video@4.0-flash')).map(x => x[0]);
    assert.deepEqual(k4FlashRes, ['', '720p']);
    const k3Dur = ctx.videoModelDurationSpec('klingai:kling-video@3-pro');
    assert.deepEqual([k3Dur.min, k3Dur.max], [3, 15]);
    const genericAirDur = ctx.videoModelDurationSpec('vidu:2@1');
    assert.deepEqual([genericAirDur.min, genericAirDur.max], [2, 30]);

    // SoonStudio Seedance 2.5 Flash -> 生成音频 + 全能参考 + 首尾帧
    const sdToggles = ctx.renderVideoCapabilityToggles('soonstudio', 'bytedance/seedance-2.5-flash');
    assert.match(sdToggles, /videoGenerateAudio/);
    assert.match(sdToggles, /videoMultimodal/);
    assert.match(sdToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(sdToggles, /videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoTrustedAsset/);

    // Grsai MiniMax H3 -> 提示词增强 + 首尾帧 + 支持音频参考输入
    const mmCaps = ctx.videoModelCapabilities('grsai', 'minimax-h3');
    assert.equal(mmCaps.supportsAudioInput, true);
    assert.equal(mmCaps.supportsVideoInput, false);
    const mmToggles = ctx.renderVideoCapabilityToggles('grsai', 'minimax-h3');
    assert.match(mmToggles, /videoEnhancePrompt/);
    assert.match(mmToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(mmToggles, /videoGenerateAudio|videoEnableUpsample|videoCameraFixed|videoWatermark|videoMultimodal|videoTrustedAsset/);

    // Grsai HappyWan -> 生成音频 + 首尾帧
    const grsaiHwToggles = ctx.renderVideoCapabilityToggles('grsai', 'happywan');
    assert.match(grsaiHwToggles, /videoGenerateAudio/);
    assert.match(grsaiHwToggles, /videoUseFrameRoles/);
    assert.doesNotMatch(grsaiHwToggles, /videoEnhancePrompt|videoEnableUpsample|videoCameraFixed|videoWatermark|videoMultimodal|videoTrustedAsset/);

    // Volcengine -> 生成音频 + 镜头固定 + 水印 + 全能参考 + 首尾帧 + 可信素材 (no enhancePrompt/enableUpsample)
    const volcToggles = ctx.renderVideoCapabilityToggles('volcengine', 'doubao-seedance-2.0');
    assert.match(volcToggles, /videoGenerateAudio/);
    assert.match(volcToggles, /videoCameraFixed/);
    assert.match(volcToggles, /videoWatermark/);
    assert.match(volcToggles, /videoMultimodal/);
    assert.match(volcToggles, /videoUseFrameRoles/);
    assert.match(volcToggles, /videoTrustedAsset/);
    assert.doesNotMatch(volcToggles, /videoEnhancePrompt|videoEnableUpsample/);

    // Generic relay fallback (comfly) keeps full toggle set
    const comflyToggles = ctx.renderVideoCapabilityToggles('comfly', 'veo3-fast');
    assert.match(comflyToggles, /videoEnhancePrompt/);
    assert.match(comflyToggles, /videoEnableUpsample/);
    assert.match(comflyToggles, /videoGenerateAudio/);
    assert.match(comflyToggles, /videoCameraFixed/);
    assert.match(comflyToggles, /videoWatermark/);
    assert.match(comflyToggles, /videoMultimodal/);
    assert.match(comflyToggles, /videoUseFrameRoles/);
    assert.match(comflyToggles, /videoTrustedAsset/);
});

test('api-settings.js defines soonstudio-runware preset and keeps soonstudio / runware providers separate', () => {
    const apiSettingsSrc = fs.readFileSync(path.join(__dirname, '../static/js/api-settings.js'), 'utf8');
    const apiSettingsHtml = fs.readFileSync(path.join(__dirname, '../static/api-settings.html'), 'utf8');
    assert.match(apiSettingsHtml, /value="https:\/\/api\.soonstudio\.ai\/runware"/);

    const presetStart = apiSettingsSrc.indexOf('const RECOMMENDED_APIS = [');
    const presetEnd = apiSettingsSrc.indexOf('function isFixedProvider(');
    assert.notEqual(presetStart, -1);
    assert.notEqual(presetEnd, -1);
    const recStart = apiSettingsSrc.indexOf('function recommendedProviderForApi(');
    const recEnd = apiSettingsSrc.indexOf('async function saveRecommendedApi(');
    const helperStart = apiSettingsSrc.indexOf('function isSoonStudioProvider(');
    const helperEnd = apiSettingsSrc.indexOf('function syncSoonStudioEndpointRow(');

    const ctx = vm.createContext({
        URL,
        RH_DEFAULT_BASE_URL: 'https://www.runninghub.ai',
        LINGJING_DEFAULT_BASE_URL: 'https://lingjing.example/v1',
        LINGJING_REGISTER_URL: 'https://lingjing.example',
        MS_DEFAULT_BASE_URL: 'https://api-inference.modelscope.cn/v1',
        ONBOARDING_GUIDES: {
            runninghub: { primaryUrl: 'https://www.runninghub.ai', secondaryUrl: 'https://www.runninghub.ai' },
            modelscope: { primaryUrl: 'https://ms.cn', secondaryUrl: 'https://ms.ai' },
        },
        normalizeImageRequestMode: m => m || 'openai',
        normalizeImageEditRoute: r => r || 'auto',
        normalizeId: s => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-'),
        providers: [
            { id: 'soonstudio', name: 'SoonStudio', base_url: 'https://api.soonstudio.ai/v1', has_key: true, model_groups: {} },
        ],
    });
    vm.runInContext(
        apiSettingsSrc.slice(presetStart, presetEnd) + '\n' +
        'this.RECOMMENDED_APIS = RECOMMENDED_APIS;\n' +
        apiSettingsSrc.slice(helperStart, helperEnd) + '\n' +
        apiSettingsSrc.slice(recStart, recEnd),
        ctx
    );

    const rwPreset = ctx.RECOMMENDED_APIS.find(a => a.id === 'soonstudio-runware');
    assert.ok(rwPreset);
    assert.equal(rwPreset.base_url, 'https://api.soonstudio.ai/runware');
    assert.deepEqual([...rwPreset.image_models], ['runware:400@1']);
    assert.ok(rwPreset.video_models.includes('klingai:kling-video@4.0'));
    assert.ok(rwPreset.video_models.includes('alibaba:happywan@0'));

    const created = ctx.recommendedProviderForApi(rwPreset);
    assert.equal(created.id, 'soonstudio-runware');
    assert.equal(created.base_url, 'https://api.soonstudio.ai/runware');
    assert.equal(ctx.isSoonStudioRunwareProvider(created), true);
    assert.equal(ctx.providers.length, 2);

    const soonPreset = ctx.RECOMMENDED_APIS.find(a => a.id === 'soonstudio');
    const existingSoon = ctx.recommendedProviderForApi(soonPreset);
    assert.equal(existingSoon.id, 'soonstudio');
    assert.equal(existingSoon.base_url, 'https://api.soonstudio.ai/v1');
    assert.equal(ctx.isSoonStudioRunwareProvider(existingSoon), false);
});

test('HappyWan supports auto duration, Kling 4.0 preserves 4k selection, and videoInputMode control tracks connected videos', () => {
    // 1) alibaba:happywan@0 allows duration='auto' alongside quick seconds, and resets to 5 on non-auto models
    const hwAutoCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'alibaba:happywan@0',
        videoDuration: 'auto',
    });
    assert.equal(hwAutoCtx.videoModelDurationSpec('alibaba:happywan@0').allowAuto, true);
    assert.equal(Boolean(hwAutoCtx.videoModelDurationSpec('happywan').allowAuto), false);
    const autoDurHtml = hwAutoCtx.renderVideoDurationControl();
    assert.equal(hwAutoCtx.settings.videoDuration, 'auto');
    assert.match(autoDurHtml, /<span>自动<\/span>/);
    assert.match(autoDurHtml, /duration-option-auto active[^>]*data-smart-param="videoDuration" data-smart-value="auto">自动 \(同原视频\)/);
    assert.match(autoDurHtml, /data-smart-param="videoDuration" data-smart-value="5">5s/);

    hwAutoCtx.settings.videoModel = 'klingai:kling-video@4.0';
    const k4DurHtml = hwAutoCtx.renderVideoDurationControl();
    assert.equal(hwAutoCtx.settings.videoDuration, 5);
    assert.match(k4DurHtml, /<span>5s<\/span>/);

    // 2) Kling 4.0 accepts and preserves 4k resolution in renderVideoResolutionControl
    const k4ResCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@4.0',
        videoResolution: '4k',
    });
    const k4ResHtml = k4ResCtx.renderVideoResolutionControl();
    assert.equal(k4ResCtx.settings.videoResolution, '4k');
    assert.match(k4ResHtml, /<span>4K<\/span>/);
    assert.match(k4ResHtml, /direct-option active" data-smart-param="videoResolution" data-smart-value="4k"/);

    // 3) renderVideoInputModeControl only renders for SoonStudio HappyWan / Kling 4.0 / Kling 4.0 Flash when video inputs exist
    const modeCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@4.0',
        videoInputMode: 'auto',
    });
    assert.equal(modeCtx.renderVideoInputModeControl('soonstudio', 'klingai:kling-video@4.0', 0), '');
    assert.equal(modeCtx.renderVideoInputModeControl('soonstudio', 'klingai:kling-video@o3-pro', 1), '');
    assert.equal(modeCtx.renderVideoInputModeControl('grsai', 'happywan', 1), '');

    for (const modelId of ['klingai:kling-video@4.0', 'klingai:kling-video@4.0-flash', 'alibaba:happywan@0', 'bytedance/seedance-2.5-flash']) {
        modeCtx.settings.videoInputMode = 'auto';
        const singleAutoHtml = modeCtx.renderVideoInputModeControl('soonstudio-runware', modelId, 1);
        assert.match(singleAutoHtml, /<span>视频编辑<\/span>/);
        assert.match(singleAutoHtml, /direct-option active" data-smart-param="videoInputMode" data-smart-value="auto"><span>自动 \(默认: 视频编辑\)/);

        const multiAutoHtml = modeCtx.renderVideoInputModeControl('soonstudio', modelId, 2);
        assert.match(multiAutoHtml, /<span>参考生视频<\/span>/);
        assert.match(multiAutoHtml, /direct-option active" data-smart-param="videoInputMode" data-smart-value="auto"><span>自动 \(默认: 参考生视频\)/);

        modeCtx.settings.videoInputMode = 'edit';
        const forceEditHtml = modeCtx.renderVideoInputModeControl('soonstudio', modelId, 2);
        assert.match(forceEditHtml, /<span>视频编辑<\/span>/);
        assert.match(forceEditHtml, /direct-option active" data-smart-param="videoInputMode" data-smart-value="edit"/);

        modeCtx.settings.videoInputMode = 'reference';
        const forceRefHtml = modeCtx.renderVideoInputModeControl('soonstudio', modelId, 1);
        assert.match(forceRefHtml, /<span>参考生视频<\/span>/);
        assert.match(forceRefHtml, /direct-option active" data-smart-param="videoInputMode" data-smart-value="reference"/);
    }

    // Seedance 2.5 Flash also allows auto duration
    const sdAutoCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'bytedance/seedance-2.5-flash',
        videoDuration: 'auto',
    });
    assert.equal(sdAutoCtx.videoModelDurationSpec('bytedance/seedance-2.5-flash').allowAuto, true);
    const sdAutoHtml = sdAutoCtx.renderVideoDurationControl();
    assert.equal(sdAutoCtx.settings.videoDuration, 'auto');
    assert.match(sdAutoHtml, /<span>自动<\/span>/);
    assert.match(sdAutoHtml, /duration-option-auto active[^>]*data-smart-param="videoDuration" data-smart-value="auto">自动 \(同原视频\)/);

    // 4) Wiring assertions in smart-canvas.js
    assert.match(smartCanvasSrc, /videoInputMode:'auto'/);
    assert.match(smartCanvasSrc, /function renderApiVideoParams\(\)[\s\S]*?renderVideoInputModeControl\(settings\.videoProvider,\s*settings\.videoModel\)/);
    assert.match(smartCanvasSrc, /key === 'videoDuration' && String\(value \?\? ''\)\.trim\(\)\.toLowerCase\(\) === 'auto'\)\s*\?\s*'auto'/);
    assert.match(smartCanvasSrc, /video_input_mode:\s*videoInputMode/);
    assert.match(smartCanvasSrc, /scopedDurSpec\.allowAuto && rawDurStr === 'auto'\)\s*\?\s*'auto'/);

    // 5) Async video task submission, recovery, cancellation, stages, & cascade assertions
    assert.match(smartCanvasSrc, /async function submitApiVideoTask\(/);
    assert.match(smartCanvasSrc, /fetch\('\/api\/canvas-video-tasks'/);
    assert.match(smartCanvasSrc, /const videoTask = await submitApiVideoTask\(prompt,\s*refs\)/);
    assert.match(smartCanvasSrc, /String\(taskId \|\| ''\)\.startsWith\('canvas_vid_'\) \? '\/api\/canvas-video-tasks\/' : '\/api\/canvas-image-tasks\/'/);
    assert.match(smartCanvasSrc, /async function fetchVideoTaskQuery\(/);
    assert.match(smartCanvasSrc, /fetch\('\/api\/video-task-query'/);
    assert.match(smartCanvasSrc, /function providerIdForSmartTask\(node,\s*task\)[\s\S]*?node\?\.runSettings\?\.videoProvider \|\| settings\.videoProvider/);
    assert.match(smartCanvasSrc, /const canRecover = Boolean\(recoverTaskId\) && \(taskKind !== 'video' \|\| task\.recoverable !== false\);/);
    assert.match(smartCanvasSrc, /async function cancelSmartCanvasTask\(nodeId,\s*localTaskId\)/);
    assert.match(smartCanvasSrc, /fetch\(`\/api\/canvas-tasks\/\$\{encodeURIComponent\(tid\)\}\/cancel`/);
    assert.match(smartCanvasSrc, /data-cancel-canvas-task/);
    assert.match(smartCanvasSrc, /if\(stage === 'uploading'\) return '上传素材中…';/);
    assert.match(smartCanvasSrc, /else if\(isApiLikeEngine\(runSettings\.engine\) && runSettings\.apiKind === 'video'\)\{[\s\S]*?submitApiVideoTask\(prompt,\s*request\.refs \|\| \[\],\s*runSettings\)/);
    assert.match(smartCanvasSrc, /expectedCount[\s\S]*?isApiLikeEngine\(settings\.engine\) && settings\.apiKind === 'video'[\s\S]*?\?\s*1/);
});

test('renderVideoCapabilityToggles has single definition and hides/shows controls per SoonStudio video route', () => {
    const toggleDefs = smartCanvasSrc.match(/function renderVideoCapabilityToggles\(/g) || [];
    assert.equal(toggleDefs.length, 1);

    const providers = [
        {
            id: 'soonstudio',
            name: 'SoonStudio',
            base_url: 'https://api.soonstudio.ai/v1',
            video_models: [
                'higgsfield-v1',
                'MiniMax-Hailuo-02',
                'MiniMax-H3-Pro',
                'kling-v2-1',
                'viduq2',
                'wan2.6-t2v',
                'doubao-seedance-1-5-pro',
                'future-video-99',
                'my-custom-kling',
            ],
            model_protocols: {
                'my-custom-kling': 'soonstudio-higgsfield',
            },
            model_names: {},
        },
    ];
    const makeCtx = (initial = {}, media = { images: 0, videos: 0, audios: 0 }) => {
        const ctx = vm.createContext({
            providers,
            videoApiProviders: () => providers,
            providerVideoModels: p => p?.video_models || [],
            escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
            escapeAttr: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
            tr: k => k,
            videoProviderHasReadyModels: () => true,
            activeComposerNode: () => ({ id: 'n1' }),
            visibleReferenceImagesFor: () => [
                ...Array.from({ length: media.images }, (_, i) => ({ url: `/img${i}.png`, kind: 'image' })),
                ...Array.from({ length: media.videos }, (_, i) => ({ url: `https://cdn/vid${i}.mp4`, kind: 'video' })),
                ...Array.from({ length: media.audios }, (_, i) => ({ url: `https://cdn/aud${i}.mp3`, kind: 'audio' })),
            ],
            imageRefsOnly: refs => refs.filter(r => r.kind === 'image'),
            videoRefsOnly: refs => refs.filter(r => r.kind === 'video'),
            audioRefsOnly: refs => refs.filter(r => r.kind === 'audio'),
            settings: Object.assign({
                videoProvider: 'soonstudio',
                videoModel: 'higgsfield-v1',
                videoDuration: 5,
                videoResolution: '720p',
                videoAspect: '16:9',
                videoMultimodal: false,
            }, initial),
        });
        vm.runInContext(extractBlock('function videoProviderById(', 'function optionHtml('), ctx);
        return ctx;
    };

    // 1) Higgsfield hides resolution, aspect, duration, and warns about unsupported video/audio
    const hf = makeCtx({ videoModel: 'higgsfield-v1' }, { images: 1, videos: 1, audios: 1 });
    assert.equal(hf.renderVideoResolutionControl(), '');
    assert.equal(hf.renderVideoAspectControl(), '');
    assert.equal(hf.renderVideoDurationControl(), '');
    const hfNotice = hf.renderVideoUnsupportedMediaNotice();
    assert.match(hfNotice, /参考视频/);
    assert.match(hfNotice, /音频/);
    const hfToggles = hf.renderVideoCapabilityToggles('soonstudio', 'higgsfield-v1');
    assert.match(hfToggles, /videoEnhancePrompt/);
    assert.doesNotMatch(hfToggles, /videoGenerateAudio|videoWatermark|videoUseFrameRoles/);

    // 2) MiniMax V1 (Hailuo) hides aspect ratio and renders discrete 6s / 10s without custom input
    const mm1 = makeCtx({ videoModel: 'MiniMax-Hailuo-02', videoDuration: 7 });
    assert.equal(mm1.renderVideoAspectControl(), '');
    const mm1Dur = mm1.renderVideoDurationControl();
    assert.equal(mm1.settings.videoDuration, 6);
    assert.match(mm1Dur, /data-smart-value="6"/);
    assert.match(mm1Dur, /data-smart-value="10"/);
    assert.doesNotMatch(mm1Dur, /duration-custom/);

    // 3) MiniMax V2 (H3) keeps aspect, multimodal, frameRoles, and 5..15s (<=10s at 1080p)
    const mm2 = makeCtx({ videoModel: 'MiniMax-H3-Pro', videoResolution: '1080p', videoDuration: 15 });
    assert.match(mm2.renderVideoAspectControl(), /data-smart-value="adaptive"/);
    assert.match(mm2.renderVideoDurationControl(), /min="5" max="10"/);

    // 4) Kling / Vidu / Qwen hide aspect on I2V, show restricted ratios on T2V, and use discrete durations
    for (const [mdl, expectedQuick, allowRatio43] of [
        ['kling-v2-1', [5, 10], false],
        ['viduq2', [4, 5, 8], false],
        ['wan2.6-t2v', [5, 10], true],
    ]) {
        const t2v = makeCtx({ videoModel: mdl }, { images: 0, videos: 0, audios: 0 });
        const arHtml = t2v.renderVideoAspectControl();
        assert.match(arHtml, /data-smart-value="16:9"/);
        assert.doesNotMatch(arHtml, /data-smart-value="21:9"/);
        if (allowRatio43) assert.match(arHtml, /data-smart-value="4:3"/);
        else assert.doesNotMatch(arHtml, /data-smart-value="4:3"/);
        const durHtml = t2v.renderVideoDurationControl();
        assert.doesNotMatch(durHtml, /duration-custom/);
        for (const q of expectedQuick) assert.match(durHtml, new RegExp(`data-smart-value="${q}"`));

        const i2v = makeCtx({ videoModel: mdl }, { images: 1, videos: 0, audios: 0 });
        assert.equal(i2v.renderVideoAspectControl(), '');
    }

    // 5) Seedance hides aspect on pure I2V, shows on T2V or multimodal
    const sdPureI2v = makeCtx({ videoModel: 'doubao-seedance-1-5-pro', videoMultimodal: false }, { images: 1, videos: 0, audios: 0 });
    assert.equal(sdPureI2v.renderVideoAspectControl(), '');
    const sdMm = makeCtx({ videoModel: 'doubao-seedance-1-5-pro', videoMultimodal: true }, { images: 1, videos: 0, audios: 0 });
    assert.match(sdMm.renderVideoAspectControl(), /data-smart-value="adaptive"/);

    // 6) Unknown future SoonStudio video model uses v2_generic safely
    const future = makeCtx({ videoModel: 'future-video-99' });
    assert.equal(future.soonStudioVideoRouteForUi('soonstudio', 'future-video-99'), 'v2_generic');
    assert.match(future.renderVideoResolutionControl(), /data-smart-value="1080p"/);
    assert.match(future.renderVideoAspectControl(), /data-smart-value="16:9"/);
    assert.match(future.renderVideoDurationControl(), /duration-custom/);

    // 7) Explicit model_protocols override drives capability visibility
    const overridden = makeCtx({ videoModel: 'my-custom-kling' });
    assert.equal(overridden.soonStudioVideoRouteForUi('soonstudio', 'my-custom-kling'), 'higgsfield');
    assert.equal(overridden.renderVideoResolutionControl(), '');
    assert.equal(overridden.renderVideoAspectControl(), '');
    assert.equal(overridden.renderVideoDurationControl(), '');
});

test('api-settings.html and api-settings.js align SoonStudio endpoints, account panel, catalog names and per-model routes', () => {
    const apiSettingsSrc = fs.readFileSync(path.join(__dirname, '../static/js/api-settings.js'), 'utf8');
    const apiSettingsHtml = fs.readFileSync(path.join(__dirname, '../static/api-settings.html'), 'utf8');

    assert.match(apiSettingsHtml, /src="\/static\/js\/api-settings\.js\?v=[0-9.]+"/);
    assert.doesNotMatch(apiSettingsHtml, /value="https:\/\/api-cn\.soonstudio\.ai\/v1"/);
    assert.match(apiSettingsHtml, /id="soonStudioAccountBlock"/);
    assert.match(apiSettingsHtml, /id="soonStudioGroupOptions"/);
    assert.match(apiSettingsHtml, /id="soonStudioTaskIdInput"/);
    assert.match(apiSettingsHtml, /onclick="loadSoonStudioSummary\(\)"/);
    assert.match(apiSettingsHtml, /onclick="loadSoonStudioCatalog\(\)"/);

    const routesStart = apiSettingsSrc.indexOf('const SOONSTUDIO_IMAGE_ROUTE_OPTIONS = [');
    const helperEnd = apiSettingsSrc.indexOf('function selectSoonStudioEndpoint(');
    const displayStart = apiSettingsSrc.indexOf('function modelDisplayName(');
    const displayEnd = apiSettingsSrc.indexOf('function providerModelBadge(');
    assert.notEqual(routesStart, -1);
    assert.notEqual(helperEnd, -1);
    assert.notEqual(displayStart, -1);
    assert.notEqual(displayEnd, -1);

    const ctx = vm.createContext({
        URL,
        providers: [],
        lastFetchedModelNames: { 'wan2.6-t2v': '万相 2.6 文生视频' },
        escapeHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])),
        providerSupportsModelProtocol: () => true,
        isRunningHubLike: () => false,
        runningHubReadableModelName: m => m,
    });
    vm.runInContext(
        apiSettingsSrc.slice(routesStart, helperEnd) + '\n' +
        apiSettingsSrc.slice(displayStart, displayEnd),
        ctx
    );

    const soonProvider = { id: 'soonstudio', base_url: 'https://api.soonstudio.ai/v1', model_protocols: {}, model_names: {} };
    assert.equal(ctx.isSoonStudioProvider({ base_url: 'https://api-cn.soonstudio.ai/v1' }), true);
    assert.equal(ctx.modelDisplayName('wan2.6-t2v', soonProvider), '万相 2.6 文生视频');

    const vidSelect = ctx.modelProtocolSelectHtml('video', 0, 'kling-v2-1', soonProvider);
    assert.match(vidSelect, /value="soonstudio-kling"/);
    assert.match(vidSelect, /value="soonstudio-v2"/);
    assert.match(vidSelect, /value="soonstudio-fal"/);
    const chatSelect = ctx.modelProtocolSelectHtml('chat', 0, 'gpt-5.4', soonProvider);
    assert.match(chatSelect, /value="soonstudio-responses"/);
});

test('renderVideoSizePickerControl unifies video resolution and aspect ratio picker across models', () => {
    // Kling 4.0: 720P / 1080P / 4K + aspect cards; clears unsupported 480p
    const klingCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'klingai:kling-video@4.0',
        videoResolution: '480p',
        videoAspect: '9:16',
    });
    const klingHtml = klingCtx.renderVideoSizePickerControl();
    assert.equal(klingCtx.settings.videoResolution, '');
    assert.match(klingHtml, /video-size-picker-control/);
    assert.match(klingHtml, /尺寸选择/);
    assert.match(klingHtml, /9:16 · 自动/);
    assert.match(klingHtml, /data-smart-param="videoResolution" data-smart-value="4k"/);
    assert.match(klingHtml, /data-smart-param="videoAspect" data-smart-value="9:16"/);
    assert.match(klingHtml, /size-ratio-card active[^>]*data-smart-param="videoAspect" data-smart-value="9:16"/);
    assert.doesNotMatch(klingHtml, /data-smart-value="480p"/);

    // Seedance 2.5 Flash: 480P / 720P
    const sdCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'bytedance/seedance-2.5-flash',
        videoResolution: '1080p',
        videoAspect: '16:9',
    });
    const sdHtml = sdCtx.renderVideoSizePickerControl();
    assert.equal(sdCtx.settings.videoResolution, '');
    assert.match(sdHtml, /data-smart-param="videoResolution" data-smart-value="480p"/);
    assert.match(sdHtml, /data-smart-param="videoResolution" data-smart-value="720p"/);
    assert.doesNotMatch(sdHtml, /data-smart-value="1080p"/);

    // HappyWan: auto / 480P / 720P / 1080P
    const hwCtx = createHarness({
        videoProvider: 'grsai',
        videoModel: 'happywan',
        videoResolution: '1080p',
        videoAspect: '1:1',
    });
    const hwHtml = hwCtx.renderVideoSizePickerControl();
    assert.match(hwHtml, /1:1 · 1080P/);
    assert.match(hwHtml, /size-res-btn active[^>]*data-smart-param="videoResolution" data-smart-value="1080p"/);

    // MiniMax-H3: 480P / 768P / 1080P
    const mmCtx = createHarness({
        videoProvider: 'grsai',
        videoModel: 'minimax-h3',
        videoResolution: '768p',
        videoAspect: '3:4',
    });
    const mmHtml = mmCtx.renderVideoSizePickerControl();
    assert.match(mmHtml, /3:4 · 768P/);
    assert.match(mmHtml, /data-smart-param="videoResolution" data-smart-value="768p"/);

    // Higgsfield: neither resolution nor aspect -> returns empty string
    const hfCtx = createHarness({
        videoProvider: 'soonstudio',
        videoModel: 'higgsfield-soul-video',
        videoResolution: '720p',
        videoAspect: '16:9',
    });
    hfCtx.providers.find(p => p.id === 'soonstudio').model_protocols = { 'higgsfield-soul-video': 'higgsfield' };
    assert.equal(hfCtx.renderVideoSizePickerControl(), '');

    // Ensure renderApiVideoParams and renderVolcengineVideoParams wire unified picker
    assert.match(smartCanvasSrc, /function renderApiVideoParams\(\)[\s\S]*?renderVideoSizePickerControl\(\)/);
    assert.match(smartCanvasSrc, /function renderVolcengineVideoParams\(\)[\s\S]*?renderVideoSizePickerControl\('volcengine', settings\.videoModel\)/);
});
