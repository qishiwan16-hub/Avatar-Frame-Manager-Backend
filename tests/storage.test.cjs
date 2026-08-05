'use strict';

const assert = require('assert');
const fsp = require('fs/promises');
const path = require('path');

const root = path.resolve(__dirname, '..');
const dataDir = path.join(root, 'data');
const plugin = require('../index.js');

function createRouter() {
    const routes = new Map();
    for (const method of ['get', 'put', 'post']) {
        routes[method] = new Map();
    }
    return {
        routes,
        get(route, handler) { routes.get.set(route, handler); },
        put(route, handler) { routes.put.set(route, handler); },
        post(route, handler) { routes.post.set(route, handler); },
    };
}

function createResponse() {
    return {
        statusCode: 200,
        headers: {},
        body: null,
        status(code) { this.statusCode = code; return this; },
        set(name, value) { this.headers[name] = value; return this; },
        type(value) { this.headers['Content-Type'] = value; return this; },
        json(value) { this.body = value; return this; },
        send(value) { this.body = value; return this; },
        end() { return this; },
    };
}

async function call(router, method, route, req = {}) {
    const handler = router.routes[method].get(route);
    assert(handler, `Missing route ${method.toUpperCase()} ${route}`);
    const res = createResponse();
    await handler(req, res);
    return res;
}

(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true });
    const router = createRouter();
    await plugin.init(router);

    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const input = {
        userFrames: [{ name: 'User frame', src: png }],
        charFrames: [],
        activeUserSrc: png,
        presets: [{ id: 'existing', name: 'Existing preset', activeUserSrc: png }],
        themeBindings: { dark: { themeId: 'dark', userFrameSrc: png } },
        userSettings: { top: -15, left: -15, width: 130, height: 130 },
    };

    const saved = await call(router, 'put', '/data', { body: input });
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.body.ok, true);
    assert.match(saved.body.data.userFrames[0].src, /^\/api\/plugins\/avatar-frame-manager\/images\/[a-f0-9]{40}\.png$/);
    assert.equal(saved.body.data.activeUserSrc, saved.body.data.userFrames[0].src);
    assert.equal(saved.body.data.themeBindings, undefined);
    assert.equal(saved.body.data.presets.length, 1);
    assert.equal(saved.body.data.presets[0].id, 'existing');
    assert.equal(saved.body.data.presets[0].themeId, 'dark');
    assert.equal(saved.body.data.presets[0].isActive, true);
    assert.equal(saved.body.data.presets[0].activeUserSrc, saved.body.data.userFrames[0].src);

    const loaded = await call(router, 'get', '/data', {});
    assert.deepEqual(loaded.body.data.userFrames, saved.body.data.userFrames);

    const status = await call(router, 'get', '/status', {});
    assert.equal(status.body.imageCount, 1);
    assert.equal(status.body.frameCount, 1);
    assert.equal(status.body.schemaVersion, 2);

    const themesDir = path.join(dataDir, 'themes');
    await fsp.mkdir(themesDir, { recursive: true });
    await fsp.writeFile(path.join(themesDir, 'night.json'), '{}');
    await fsp.writeFile(path.join(themesDir, 'day.json'), '{}');
    const themes = await call(router, 'get', '/themes', { user: { directories: { themes: themesDir } } });
    assert.deepEqual(themes.body.themes.map(item => item.id), ['day', 'night']);

    const gc = await call(router, 'post', '/gc', { body: {} });
    assert.equal(gc.body.removed, 0);
    assert.equal(gc.body.kept, 1);

    await fsp.rm(dataDir, { recursive: true, force: true });
    await fsp.mkdir(dataDir, { recursive: true });
    await fsp.writeFile(path.join(dataDir, '.gitkeep'), '');
    console.log('storage.test.cjs: ok');
})().catch(async error => {
    console.error(error);
    process.exitCode = 1;
});
