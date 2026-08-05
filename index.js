'use strict';

// Avatar Frame Manager storage plugin for SillyTavern.
// The plugin is mounted by Tavern at /api/plugins/avatar-frame-manager.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const info = {
    id: 'avatar-frame-manager',
    name: 'Avatar Frame Manager Storage',
    description: 'Server-side storage for avatar frames, settings, and theme-scoped presets.',
};

const DATA_DIR = path.join(__dirname, 'data');
const IMAGES_DIR = path.join(DATA_DIR, 'images');
const RECOVERY_DIR = path.join(DATA_DIR, 'recovery');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const USER_FRAMES_FILE = path.join(DATA_DIR, 'frames-user.json');
const CHAR_FRAMES_FILE = path.join(DATA_DIR, 'frames-char.json');
const LEGACY_FILE = path.join(DATA_DIR, 'frame-data.json');
const IMAGE_URL_PREFIX = '/api/plugins/avatar-frame-manager/images/';
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RECOVERY_SNAPSHOTS = 5;
const IMAGE_NAME_RE = /^[a-f0-9]{40}\.(jpg|png|webp|gif|bmp)$/i;
const DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp|gif|bmp);base64,([A-Za-z0-9+/=\s]+)$/i;
const MIME_TO_EXT = { jpeg: 'jpg', jpg: 'jpg', png: 'png', webp: 'webp', gif: 'gif', bmp: 'bmp' };

let writeQueue = Promise.resolve();

function ensureDirectories() {
    fs.mkdirSync(IMAGES_DIR, { recursive: true });
    fs.mkdirSync(RECOVERY_DIR, { recursive: true });
}

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function readJson(filePath, fallback = null) {
    try {
        return JSON.parse(await fsp.readFile(filePath, 'utf8'));
    } catch (error) {
        if (error && error.code === 'ENOENT') return fallback;
        throw error;
    }
}

async function writeJsonAtomic(filePath, value) {
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fsp.writeFile(temporary, JSON.stringify(value, null, 2), 'utf8');
    await fsp.rename(temporary, filePath);
}

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

function normalizeData(data) {
    const source = isObject(data) ? cloneJson(data) : {};
    source.userFrames = Array.isArray(source.userFrames) ? source.userFrames : [];
    source.charFrames = Array.isArray(source.charFrames) ? source.charFrames : [];
    source.presets = Array.isArray(source.presets) ? source.presets : [];
    const bindings = isObject(source.themeBindings) ? source.themeBindings : {};
    for (const [rawThemeId, rawBinding] of Object.entries(bindings)) {
        const binding = isObject(rawBinding) ? rawBinding : {};
        const themeId = String(binding.themeId || rawThemeId || '').trim();
        if (!themeId) continue;
        let preset = source.presets.find(item => isObject(item) && String(item.themeId || '').trim() === themeId);
        if (!preset) {
            preset = source.presets.find(item => isObject(item) && !String(item.themeId || '').trim() &&
                (item.activeUserSrc || item.userFrameSrc || null) === (binding.userFrameSrc || binding.frameSrc || binding.src || null) &&
                (item.activeCharSrc || item.charFrameSrc || null) === (binding.charFrameSrc || null));
        }
        if (!preset) {
            preset = {
                id: `afm-theme-${crypto.createHash('sha1').update(themeId).digest('hex').slice(0, 12)}`,
                name: `${String(binding.themeName || themeId).trim()}（原绑定）`,
                activeUserSrc: binding.userFrameSrc || binding.frameSrc || binding.src || null,
                activeCharSrc: binding.charFrameSrc || null,
                pseudoTarget: source.pseudoTarget === 'before' ? 'before' : 'after',
                updatedAt: Number(binding.updatedAt) || Date.now(),
            };
            source.presets.push(preset);
        }
        preset.themeId = themeId;
        preset.themeName = String(binding.themeName || themeId).trim() || themeId;
        preset.isActive = true;
    }
    delete source.themeBindings;
    source.schemaVersion = 2;
    return source;
}

async function readData() {
    const config = await readJson(CONFIG_FILE, null);
    if (!config) {
        const legacy = await readJson(LEGACY_FILE, null);
        if (legacy) return normalizeData(legacy);
    }
    const currentConfig = config || {};
    const userFrames = await readJson(USER_FRAMES_FILE, []);
    const charFrames = await readJson(CHAR_FRAMES_FILE, []);
    return normalizeData({ ...currentConfig, userFrames, charFrames });
}

function isImageUrl(value) {
    return typeof value === 'string' && value.startsWith(IMAGE_URL_PREFIX) && IMAGE_NAME_RE.test(path.basename(value));
}

function imageNameFromUrl(value) {
    return isImageUrl(value) ? path.basename(value) : null;
}

function collectStrings(value, callback) {
    if (typeof value === 'string') {
        callback(value);
        return;
    }
    if (Array.isArray(value)) {
        value.forEach(item => collectStrings(item, callback));
        return;
    }
    if (isObject(value)) Object.values(value).forEach(item => collectStrings(item, callback));
}

function collectReferencedImages(data) {
    const result = new Set();
    collectStrings(data, value => {
        const name = imageNameFromUrl(value);
        if (name) result.add(name);
    });
    return result;
}

async function storeDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string') return null;
    const match = DATA_URL_RE.exec(dataUrl.trim());
    if (!match) return null;
    const ext = MIME_TO_EXT[match[1].toLowerCase()];
    const bytes = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;

    const hash = crypto.createHash('sha1').update(bytes).digest('hex');
    const name = `${hash}.${ext}`;
    const filePath = path.join(IMAGES_DIR, name);
    try {
        await fsp.access(filePath, fs.constants.F_OK);
    } catch (error) {
        await fsp.writeFile(filePath, bytes, { flag: 'wx' }).catch(writeError => {
            if (!writeError || writeError.code !== 'EEXIST') throw writeError;
        });
    }
    return { name, url: IMAGE_URL_PREFIX + name, size: bytes.length, mime: `image/${ext === 'jpg' ? 'jpeg' : ext}` };
}

async function externalizeImages(data) {
    const result = cloneJson(data);
    const replacements = new Map();
    const visit = async value => {
        if (Array.isArray(value)) {
            for (let index = 0; index < value.length; index++) value[index] = await visit(value[index]);
            return value;
        }
        if (!isObject(value)) {
            if (typeof value !== 'string' || !value.startsWith('data:image/')) return value;
            if (!replacements.has(value)) replacements.set(value, await storeDataUrl(value));
            const stored = replacements.get(value);
            return stored ? stored.url : value;
        }
        for (const key of Object.keys(value)) value[key] = await visit(value[key]);
        return value;
    };
    return visit(result);
}

async function snapshotCurrentData() {
    const data = await readData();
    const name = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}.json`;
    await writeJsonAtomic(path.join(RECOVERY_DIR, name), data);
    const files = (await fsp.readdir(RECOVERY_DIR)).filter(file => file.endsWith('.json')).sort().reverse();
    await Promise.all(files.slice(MAX_RECOVERY_SNAPSHOTS).map(file => fsp.unlink(path.join(RECOVERY_DIR, file)).catch(() => {})));
    return name;
}

async function writeData(input) {
    const normalized = await externalizeImages(normalizeData(input));
    await snapshotCurrentData().catch(() => {});
    const config = { ...normalized };
    delete config.userFrames;
    delete config.charFrames;
    config.schemaVersion = 2;
    config.updatedAt = new Date().toISOString();
    await writeJsonAtomic(USER_FRAMES_FILE, normalized.userFrames);
    await writeJsonAtomic(CHAR_FRAMES_FILE, normalized.charFrames);
    await writeJsonAtomic(CONFIG_FILE, config);
    return readData();
}

function enqueueWrite(task) {
    const next = writeQueue.then(task, task);
    writeQueue = next.catch(() => {});
    return next;
}

function sendError(res, status, message, code = 'storage_error') {
    return res.status(status).json({ ok: false, error: message, code });
}

async function readImageFile(name) {
    if (!IMAGE_NAME_RE.test(name)) return null;
    const filePath = path.join(IMAGES_DIR, name);
    if (!filePath.startsWith(IMAGES_DIR + path.sep)) return null;
    try {
        const data = await fsp.readFile(filePath);
        return { data, ext: name.split('.').pop().toLowerCase() };
    } catch (error) {
        if (error && error.code === 'ENOENT') return null;
        throw error;
    }
}

async function garbageCollectImages() {
    const data = await readData();
    const referenced = collectReferencedImages(data);
    const recoveryFiles = (await fsp.readdir(RECOVERY_DIR)).filter(file => file.endsWith('.json'));
    for (const file of recoveryFiles) {
        const snapshot = await readJson(path.join(RECOVERY_DIR, file), null);
        if (snapshot) collectReferencedImages(snapshot).forEach(name => referenced.add(name));
    }
    const files = await fsp.readdir(IMAGES_DIR);
    let removed = 0;
    for (const file of files) {
        if (!IMAGE_NAME_RE.test(file) || referenced.has(file)) continue;
        await fsp.unlink(path.join(IMAGES_DIR, file)).catch(() => {});
        removed++;
    }
    return { removed, kept: referenced.size };
}

async function init(router) {
    ensureDirectories();

    router.get('/status', async (req, res) => {
        try {
            const data = await readData();
            const imageFiles = (await fsp.readdir(IMAGES_DIR)).filter(file => IMAGE_NAME_RE.test(file));
            res.json({ ok: true, version: 2, schemaVersion: 2, storage: 'server', imageCount: imageFiles.length, frameCount: data.userFrames.length + data.charFrames.length, imageUrlPrefix: IMAGE_URL_PREFIX });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.get('/data', async (req, res) => {
        try {
            res.set('Cache-Control', 'no-store');
            res.json({ ok: true, data: await readData() });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.get('/themes', async (req, res) => {
        try {
            const themesDirectory = req && req.user && req.user.directories && req.user.directories.themes;
            if (!themesDirectory) return sendError(res, 404, 'Theme directory is unavailable', 'themes_unavailable');
            const entries = await fsp.readdir(themesDirectory, { withFileTypes: true });
            const themes = entries
                .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
                .map(entry => entry.name.slice(0, -5))
                .filter(name => name && name !== 'settings')
                .sort((left, right) => left.localeCompare(right));
            res.json({ ok: true, themes: themes.map(name => ({ id: name, name })) });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.put('/data', async (req, res) => {
        if (!isObject(req.body)) return sendError(res, 400, 'A JSON object is required', 'invalid_body');
        try {
            const data = await enqueueWrite(() => writeData(req.body));
            res.json({ ok: true, data });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.post('/images', async (req, res) => {
        const payload = req.body || {};
        const dataUrl = payload.dataUrl || payload.data || '';
        try {
            const stored = await storeDataUrl(dataUrl);
            if (!stored) return sendError(res, 400, 'Only valid JPEG, PNG, WebP, GIF, or BMP data URLs up to 20 MB are accepted', 'invalid_image');
            res.json({ ok: true, ...stored });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.get('/images/:name', async (req, res) => {
        try {
            const image = await readImageFile(req.params.name);
            if (!image) return res.status(404).end();
            const mime = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' }[image.ext];
            res.set('Cache-Control', 'public, max-age=31536000, immutable');
            res.type(mime).send(image.data);
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.post('/gc', async (req, res) => {
        try {
            res.json({ ok: true, ...(await enqueueWrite(garbageCollectImages)) });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.get('/recovery/diagnose', async (req, res) => {
        try {
            const data = await readData();
            const files = await fsp.readdir(RECOVERY_DIR);
            res.json({ ok: true, schemaVersion: 2, frameCount: data.userFrames.length + data.charFrames.length, imageCount: (await fsp.readdir(IMAGES_DIR)).filter(file => IMAGE_NAME_RE.test(file)).length, snapshots: files.filter(file => file.endsWith('.json')).sort().reverse() });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.post('/recovery/checkpoints', async (req, res) => {
        try {
            res.json({ ok: true, snapshot: await enqueueWrite(snapshotCurrentData) });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });

    router.post('/recovery/restore', async (req, res) => {
        const name = String(req.body && req.body.snapshot || '');
        if (!/^\d+-[a-f0-9]{6}\.json$/i.test(name)) return sendError(res, 400, 'Invalid snapshot name', 'invalid_snapshot');
        try {
            const snapshot = await readJson(path.join(RECOVERY_DIR, name), null);
            if (!snapshot) return sendError(res, 404, 'Snapshot not found', 'not_found');
            const data = await enqueueWrite(() => writeData(snapshot));
            res.json({ ok: true, data });
        } catch (error) {
            sendError(res, 500, error.message);
        }
    });
}

module.exports = { info, init };
