// PLY → 3D Tiles 转换服务（零运行时依赖，转换器与 Cesium 走 npm 安装）
//
// 用法：
//   node server.mjs                       # 端口 8130，工作区 = 当前目录
//   node server.mjs --port 8140           # 换端口
//   node server.mjs --root D:/webGIS/3dgs # 指定工作区（PLY 与生成的瓦片都在这下面）
//   node server.mjs --models demo/models  # 单独指定扫描 PLY 的目录
//   node server.mjs --open                # 启动后自动打开浏览器
//
// 路由：
//   /__tool/            转换界面（本目录 index.html）
//   /__viewer/          查看器（本目录 viewer.html，?tileset= 指定要看的瓦片集）
//   /cesium/*           node_modules/cesium 的 Build 产物
//   /api/plys           列出可转换的 PLY
//   /api/inspect        检查输出目录状态
//   /api/convert        启动转换，NDJSON 流式回传日志
//   /api/cancel         中断当前转换
//   /api/tilesets       列出 --models 下所有 tileset.json
//   /api/save-tileset   把摆放位置写回 tileset.json（查看器用）
//   其他                静态托管 --root 目录（模型、生成的瓦片都在这里）

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/* ---------------------------- 启动参数 ---------------------------- */

function argValue(name, fallback) {
    const i = process.argv.indexOf('--' + name);
    if (i < 0) return fallback;
    const v = process.argv[i + 1];
    return v && !v.startsWith('--') ? v : fallback;
}

const PORT = Number(argValue('port', 8130));
const HOST = '127.0.0.1';
const OPEN_BROWSER = process.argv.includes('--open');
const ROOT = path.resolve(argValue('root', process.cwd()));

/** 没有显式 --models 时，按常见约定猜一个存在的位置 */
function guessModelsDir(root) {
    for (const rel of ['models', 'demo/models', 'data']) {
        const p = path.join(root, rel);
        if (fs.existsSync(p)) return p;
    }
    return root;
}

const MODELS_DIR = path.resolve(ROOT, argValue('models', guessModelsDir(ROOT)));

/* ---------------------------- 依赖定位 ---------------------------- */

/** 从 node_modules 里找转换器 CLI（也允许 --cli 或环境变量覆盖） */
function resolveConverter() {
    const rel = path.join('bin', '3dgs-ply-3dtiles-converter.js');
    const override = argValue('cli', process.env.PLY2TILES_CLI);
    if (override) return path.resolve(override);
    try {
        return path.join(path.dirname(require.resolve('3dgs-ply-3dtiles-converter/package.json')), rel);
    } catch { /* 下面兜底 */ }
    const local = path.join(HERE, 'node_modules', '3dgs-ply-3dtiles-converter', rel);
    return fs.existsSync(local) ? local : null;
}

const CLI = resolveConverter();

/** Cesium 的 UMD 构建目录 */
function resolveCesium() {
    try {
        return path.join(path.dirname(require.resolve('cesium/package.json')), 'Build', 'Cesium');
    } catch { /* 下面兜底 */ }
    const local = path.join(HERE, 'node_modules', 'cesium', 'Build', 'Cesium');
    return fs.existsSync(local) ? local : null;
}

const CESIUM_DIR = resolveCesium();
const UI_DIR = HERE;

/* ---------------------------- 工具函数 ---------------------------- */

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.bin': 'application/octet-stream',
    '.ply': 'application/octet-stream',
    '.splat': 'application/octet-stream',
    '.ksplat': 'application/octet-stream',
    '.spz': 'application/octet-stream',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ktx2': 'image/ktx2',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
};

let current = null;   // { child, input, output }

function toAbs(p) {
    if (!p) return '';
    const norm = String(p).replace(/\\/g, '/');
    return path.isAbsolute(norm) ? path.resolve(norm) : path.resolve(ROOT, norm);
}

function insideRoot(p) {
    const rel = path.relative(ROOT, p);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * URL 路径 → 磁盘路径。
 * 注意不能直接用 toAbs：Windows 上 path.isAbsolute('/models/x') 为 true，
 * 会被解析成 D:\models\x 从而越界。这里把前导 / 当作「相对工作区」。
 */
function urlToAbs(p) {
    const s = String(p || '').replace(/\\/g, '/').trim();
    if (!s) return '';
    if (/^[a-zA-Z]:\//.test(s)) return path.resolve(s);
    return path.resolve(ROOT, s.replace(/^\/+/, ''));
}

function sendJson(res, code, obj) {
    res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(obj));
}

async function exists(p) {
    try { await fsp.access(p); return true; } catch { return false; }
}

/** 递归找 PLY（限制深度，跳过 node_modules 和已生成的瓦片目录） */
async function findPly(dir, depth = 0, out = []) {
    if (depth > 3) return out;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
    for (const e of entries) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
            if (e.name.endsWith('_tiles')) continue;
            await findPly(full, depth + 1, out);
        } else if (e.name.toLowerCase().endsWith('.ply')) {
            const st = await fsp.stat(full);
            out.push({ name: e.name, path: full.replace(/\\/g, '/'), size: st.size, mtime: st.mtimeMs });
        }
    }
    return out;
}

async function dirSize(dir) {
    let total = 0;
    const walk = async d => {
        let entries;
        try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            const full = path.join(d, e.name);
            if (e.isDirectory()) await walk(full);
            else { try { total += (await fsp.stat(full)).size; } catch { /* ignore */ } }
        }
    };
    await walk(dir);
    return total;
}

/** 在 models 目录下找所有 tileset.json（最多 3 层），给查看器做列表 */
async function findTilesets(dir, depth = 0) {
    const out = [];
    if (depth > 3) return out;

    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }

    for (const e of entries) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(dir, e.name);

        if (e.isDirectory()) {
            out.push(...await findTilesets(full, depth + 1));
            continue;
        }
        if (e.name !== 'tileset.json') continue;

        const item = {
            name: path.basename(dir),
            dir: path.relative(ROOT, dir).replace(/\\/g, '/'),
            url: '/' + path.relative(ROOT, full).replace(/\\/g, '/'),
            hasTransform: false,
            bytes: 0,
            mtime: 0,
        };
        try {
            const st = await fsp.stat(full);
            item.bytes = st.size;
            item.mtime = st.mtimeMs;
            const j = JSON.parse(await fsp.readFile(full, 'utf8'));
            item.hasTransform = !!(j.root && Array.isArray(j.root.transform) && j.root.transform.length === 16);
        } catch { /* 坏文件也列出来，让人能看到 */ }

        out.push(item);
    }
    return out;
}

/* ---------------------------- 静态托管 ---------------------------- */


/** 把一个目录挂到 URL 前缀下，拒绝越界路径 */
async function serveFrom(res, baseDir, relPath) {
    const target = path.resolve(baseDir, decodeURIComponent(relPath).replace(/^\/+/, ''));
    const rel = path.relative(baseDir, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        res.writeHead(403).end('forbidden');
        return;
    }
    let file = target;
    try {
        const st = await fsp.stat(file);
        if (st.isDirectory()) file = path.join(file, 'index.html');
    } catch {
        res.writeHead(404).end('not found');
        return;
    }
    try {
        const st = await fsp.stat(file);
        const ext = path.extname(file).toLowerCase();
        // tileset.json 会被反复重写（保存位置后要立刻重新加载），必须禁用缓存，
        // 否则浏览器/Cesium 会拿到旧文件，画面停在旧位置。
        const noStore = ext === '.html' || /tileset\.json$/i.test(file);
        res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Content-Length': st.size,
            'Cache-Control': noStore ? 'no-store' : 'public, max-age=60',
        });
        fs.createReadStream(file).pipe(res);
    } catch {
        res.writeHead(404).end('not found');
    }
}

/* ---------------------------- 转换 ---------------------------- */

function buildArgs(input, output, o = {}) {
    const args = [input, output, '--no-open-inspector'];

    if (o.inputConvention) args.push('--input-convention', o.inputConvention);
    if (o.memoryBudget > 0) args.push('--memory-budget', String(o.memoryBudget));
    if (o.sh !== '' && o.sh !== undefined && o.sh !== null) args.push('--sh', String(o.sh));
    if (o.opacityFilter !== '' && o.opacityFilter !== undefined) args.push('--opacity-filter', String(o.opacityFilter));
    if (o.maxDepth) args.push('--max-depth', String(o.maxDepth));
    if (o.maxLeafLimit) args.push('--max-leaf-limit', String(o.maxLeafLimit));
    if (o.lodMultiplier) args.push('--lod-multiplier', String(o.lodMultiplier));
    if (o.samplingRatePerLevel) args.push('--sampling-rate-per-level', String(o.samplingRatePerLevel));
    if (o.coordinate) args.push('--coordinate', JSON.stringify(o.coordinate));
    if (o.obb) args.push('--obb');
    if (o.aabb) args.push('--aabb');

    return args;
}

async function handleConvert(req, res, body) {
    const input = toAbs(body.input);
    const output = toAbs(body.output);

    if (!CLI) {
        return sendJson(res, 500, { error: '找不到转换器，请先运行 npm install' });
    }
    if (!input.toLowerCase().endsWith('.ply')) {
        return sendJson(res, 400, { error: '输入必须是 .ply 文件' });
    }
    if (!(await exists(input))) {
        return sendJson(res, 400, { error: '找不到 PLY 文件：' + input });
    }
    if (!insideRoot(output)) {
        return sendJson(res, 400, { error: '输出目录必须位于工作区内：' + ROOT + '（否则页面无法访问瓦片）' });
    }
    if (input === output) {
        return sendJson(res, 400, { error: '输入输出不能相同' });
    }

    // 转换器会先删掉输出目录再重建，这里拦住「指向已有重要目录」的误操作
    if (await exists(output)) {
        const entries = await fsp.readdir(output).catch(() => []);
        const looksLikeTiles = entries.includes('tileset.json') || entries.includes('build_summary.json');
        if (entries.length && !looksLikeTiles) {
            return sendJson(res, 400, {
                error: '输出目录已存在且不是瓦片目录（没有 tileset.json），为防误删请换一个目录',
            });
        }
    }

    if (current) {
        return sendJson(res, 409, { error: '已有转换任务在跑，请先等待或取消' });
    }

    res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
    });
    const emit = obj => res.write(JSON.stringify(obj) + '\n');

    emit({ type: 'start', input, output });

    const args = buildArgs(input, output, body.options || {});
    const child = spawn(process.execPath, [CLI, ...args], {
        cwd: ROOT,
        windowsHide: true,
        env: { ...process.env, FORCE_COLOR: '0' },
    });
    current = { child, input, output };

    const pipe = chunk => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
            if (line.trim()) emit({ type: 'log', line });
        }
    };
    child.stdout.on('data', pipe);
    child.stderr.on('data', pipe);

    let cancelled = false;
    req.on('close', () => {
        // 浏览器断开（刷新/关页）也把子进程收掉，避免留下孤儿进程
        if (current && current.child === child && child.exitCode === null) {
            cancelled = true;
            child.kill();
        }
    });

    child.on('error', err => {
        emit({ type: 'error', message: err.message });
        current = null;
        res.end();
    });

    child.on('close', async code => {
        current = null;
        if (cancelled) {
            emit({ type: 'cancelled' });
            res.end();
            return;
        }
        if (code !== 0) {
            emit({ type: 'error', message: `转换失败，退出码 ${code}` });
            res.end();
            return;
        }

        // 转换成功后清理临时工作区（工具本身不删）。删不掉时不把它算进体积
        const tmp = path.join(output, '.tmp-ply-partitions');
        const removedTmp = await rmWithRetry(tmp);
        const tmpLeft = !removedTmp && (await exists(tmp));

        let summary = null;
        try {
            summary = JSON.parse(await fsp.readFile(path.join(output, 'build_summary.json'), 'utf8'));
        } catch { /* ignore */ }

        let tiles = 0;
        const countTiles = async d => {
            let entries;
            try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
            for (const e of entries) {
                const full = path.join(d, e.name);
                if (e.isDirectory()) await countTiles(full);
                else if (e.name.endsWith('.glb')) tiles++;
            }
        };
        await countTiles(path.join(output, 'tiles'));

        let bytes = await dirSize(output);
        if (tmpLeft) bytes -= await dirSize(tmp);
        const rel = path.relative(ROOT, output).replace(/\\/g, '/');

        emit({
            type: 'done',
            output,
            rel,
            url: '/' + rel + '/tileset.json',
            tiles,
            bytes,
            removedTmp,
            tmpLeft,
            splats: summary ? summary.converted_splats : null,
            inputSplats: summary ? summary.input_splats : null,
            shDegree: summary ? summary.sh_degree : null,
            levels: summary && summary.diagnostics ? summary.diagnostics.tree.available_levels : null,
            timings: summary ? summary.diagnostics.timings_ms : null,
        });
        res.end();
    });
}

/** Windows 上刚结束的进程偶尔还占着文件句柄，删除会 EPERM/EBUSY，重试几次 */
async function rmWithRetry(dir, attempts = 6, wait = 400) {
    for (let i = 0; i < attempts; i++) {
        if (!(await exists(dir))) return true;
        try {
            await fsp.rm(dir, { recursive: true, force: true });
            return true;
        } catch (e) {
            if (i === attempts - 1) {
                console.warn('清理临时目录失败：', e.code, e.message);
                return false;
            }
            await new Promise(r => setTimeout(r, wait));
        }
    }
    return false;
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let data = '';
        req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
        req.on('end', () => {
            try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); }
        });
        req.on('error', reject);
    });
}

/* ---------------------------- 路由 ---------------------------- */

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const p = url.pathname;

    try {
        if (p === '/' || p === '/__tool') {
            res.writeHead(302, { Location: '/__tool/' });
            return res.end();
        }

        if (p.startsWith('/__tool/')) {
            return serveFrom(res, UI_DIR, p.slice('/__tool/'.length));
        }

        if (p === '/__viewer' || p === '/__viewer/') {
            return serveFrom(res, UI_DIR, 'viewer.html');
        }

        if (p.startsWith('/cesium/')) {
            if (!CESIUM_DIR) {
                res.writeHead(500).end('cesium not installed, run npm install');
                return;
            }
            return serveFrom(res, CESIUM_DIR, p.slice('/cesium/'.length));
        }

        if (p === '/api/plys') {
            const files = await findPly(MODELS_DIR);
            files.sort((a, b) => a.path.localeCompare(b.path));
            return sendJson(res, 200, {
                root: ROOT,
                models: MODELS_DIR.replace(/\\/g, '/'),
                files,
            });
        }

        if (p === '/api/convert' && req.method === 'POST') {
            const body = await readJson(req);
            return handleConvert(req, res, body);
        }

        if (p === '/api/cancel' && req.method === 'POST') {
            if (!current) return sendJson(res, 200, { ok: false, message: '没有正在进行的任务' });
            current.child.kill();
            return sendJson(res, 200, { ok: true });
        }

        if (p === '/api/ping') {
            return sendJson(res, 200, {
                ok: true,
                root: ROOT,
                models: MODELS_DIR,
                converter: CLI,
                cesium: CESIUM_DIR,
                busy: !!current,
            });
        }

        if (p === '/api/inspect') {
            const target = toAbs(url.searchParams.get('path') || '');
            if (!target) return sendJson(res, 400, { error: '缺少 path' });
            const has = await exists(target);
            if (!has) return sendJson(res, 200, { exists: false });
            const entries = await fsp.readdir(target).catch(() => []);
            const isTiles = entries.includes('tileset.json');
            let hasTransform = false;
            if (isTiles) {
                try {
                    const j = JSON.parse(await fsp.readFile(path.join(target, 'tileset.json'), 'utf8'));
                    hasTransform = Array.isArray(j.root && j.root.transform) && j.root.transform.length === 16;
                } catch { /* ignore */ }
            }
            return sendJson(res, 200, {
                exists: true,
                isTiles,
                hasTransform,
                entries: entries.length,
                bytes: isTiles ? await dirSize(target) : 0,
            });
        }

        if (p === '/api/tilesets') {
            const files = await findTilesets(MODELS_DIR);
            files.sort((a, b) => a.url.localeCompare(b.url));
            return sendJson(res, 200, {
                root: ROOT,
                models: MODELS_DIR.replace(/\\/g, '/'),
                files,
            });
        }

        if (p === '/api/save-tileset' && req.method === 'POST') {
            const body = await readJson(req);
            const target = urlToAbs(body.path || '');
            if (!target || path.basename(target).toLowerCase() !== 'tileset.json') {
                return sendJson(res, 400, { error: 'path 必须指向一个 tileset.json' });
            }
            if (!insideRoot(target)) {
                return sendJson(res, 403, { error: 'path 超出了工作区范围' });
            }
            if (!body.tileset || typeof body.tileset !== 'object') {
                return sendJson(res, 400, { error: '缺少 tileset 内容' });
            }
            if (!body.tileset.root || !Array.isArray(body.tileset.root.transform) ||
                body.tileset.root.transform.length !== 16) {
                return sendJson(res, 400, { error: 'tileset.root.transform 不是 16 个数的矩阵' });
            }

            const text = JSON.stringify(body.tileset);

            // 第一次覆盖前，若原文件还没有 transform，先留一份原件
            let backup = null;
            const bak = path.join(path.dirname(target), 'tileset.original.json');
            try {
                if (!(await exists(bak)) && (await exists(target))) {
                    const cur = await fsp.readFile(target, 'utf8');
                    const curJson = JSON.parse(cur);
                    const had = curJson && curJson.root && Array.isArray(curJson.root.transform);
                    if (!had) {
                        await fsp.writeFile(bak, cur, 'utf8');
                        backup = path.basename(bak);
                    }
                }
            } catch (e) {
                console.warn('备份 tileset.json 失败：', e.message);
            }

            // 先写临时文件再改名，避免写一半
            if (!(await exists(path.dirname(target)))) {
                return sendJson(res, 404, { error: '目录不存在：' + path.relative(ROOT, path.dirname(target)).replace(/\\/g, '/') });
            }
            const tmp = target + '.tmp-' + process.pid;
            await fsp.writeFile(tmp, text, 'utf8');
            await fsp.rename(tmp, target);

            return sendJson(res, 200, {
                ok: true,
                path: path.relative(ROOT, target).replace(/\\/g, '/'),
                bytes: Buffer.byteLength(text),
                backup,
            });
        }

        // 其余路径都当作工作区里的静态文件
        return serveFrom(res, ROOT, p);
    } catch (err) {
        console.error(err);
        if (!res.headersSent) sendJson(res, 500, { error: err.message });
        else res.end();
    }
});

server.listen(PORT, HOST, () => {
    const ui = `http://${HOST}:${PORT}/__tool/`;
    console.log('');
    console.log('  PLY → 3D Tiles 转换服务');
    console.log('  转换界面：' + ui);
    console.log('  查看器：  ' + `http://${HOST}:${PORT}/__viewer/`);
    console.log('  工作区：' + ROOT);
    console.log('  PLY：  ' + MODELS_DIR);
    if (!CLI) console.log('  ⚠  未找到转换器，请先运行 npm install');
    if (!CESIUM_DIR) console.log('  ⚠  未找到 Cesium，请先运行 npm install');
    console.log('');
    console.log('  Ctrl+C 结束。');
    console.log('');

    if (OPEN_BROWSER) {
        const cmd = process.platform === 'win32' ? 'cmd'
            : process.platform === 'darwin' ? 'open' : 'xdg-open';
        const args = process.platform === 'win32' ? ['/c', 'start', '', ui] : [ui];
        // 无桌面环境（服务器/容器）里 xdg-open 可能不存在，忽略错误，服务本身照常跑
        spawn(cmd, args, { detached: true, stdio: 'ignore' })
            .on('error', () => {})
            .unref();
    }
});
