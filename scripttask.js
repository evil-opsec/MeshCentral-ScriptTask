/**
 * @description MeshCentral ScriptTask
 * @author Ryan Blenis (original), rewritten for group/tag scheduling and per-OS scripts
 * @license Apache-2.0
 */
"use strict";

module.exports.scripttask = function (parent) {
    const crypto = require('crypto');
    delete require.cache[__filename];
    const fresh = file => { delete require.cache[require.resolve(__dirname + '/' + file)]; return require(__dirname + '/' + file); };
    const S = fresh('schedule.js');
    const REMOTECOMMAND = 0x00020000;
    const FILETYPES = ['ps1', 'bat', 'bash'];
    const MAX_CONTENT = 1024 * 1024, MAX_OUTPUT = 100000;

    const obj = {};
    obj.parent = parent;
    obj.meshServer = parent.parent;
    obj.db = null;
    obj.VIEWS = __dirname + '/views/';
    obj.exports = ['onDeviceRefreshEnd', 'onWebUIStartupEnd', 'goPageEnd', 'stReply', 'stChanged'];

    // MeshCentral loads plugins before its permission functions exist, so this is also called from server_startup.
    function registerPermissions() {
        if (typeof parent.registerPermissions !== 'function') return;
        parent.registerPermissions('scripttask', {
            can_edit_library: { title: 'Edit script library', desc: 'Create, change and delete shared scripts, folders and global/script variables. These run wherever anyone has scheduled them.', default: 'denied' }
        });
    }
    registerPermissions();

    const now = () => Math.floor(Date.now() / 1000);
    const web = () => obj.meshServer.webserver;
    const fail = msg => { const e = new Error(msg); e.expected = true; throw e; };

    // Everything that creates jobs or changes schedules runs one at a time, so nothing is queued twice.
    let chain = Promise.resolve();
    const locked = fn => { const p = chain.then(fn); chain = p.catch(() => { }); return p; };

    /* ---------------------------------------------------------------- browser side (serialized into the web UI) */

    obj.onDeviceRefreshEnd = function () {
        pluginHandler.registerPluginTab({ tabTitle: 'ScriptTask', tabId: 'pluginScriptTask' });
        QA('pluginScriptTask', '<iframe id="pluginIframeScriptTask" style="width:100%;height:600px;border:0" src="pluginadmin.ashx?pin=scripttask&user=1"></iframe>');
    };

    obj.onWebUIStartupEnd = function () { pluginHandler.scripttask.goPageEnd(typeof xxcurrentView === 'number' ? xxcurrentView : 0); };
    // A browser refresh restores the plugin page with an empty frame, so reopen ScriptTask if it was showing.
    obj.goPageEnd = function (view) {
        var frame = document.getElementById('p43iframe');
        if (view != 43 || frame == null) return;
        try {
            var src = frame.getAttribute('src');
            if (src) sessionStorage.setItem('scripttask.open', src.indexOf('pin=scripttask') >= 0 ? '1' : '');
            else if (sessionStorage.getItem('scripttask.open') === '1') setTimeout(function () { if (!frame.getAttribute('src')) goPlugin('scripttask', 'ScriptTask'); }, 0);
        } catch (e) { }
    };

    obj.stReply = function (server, message) {
        ['pluginIframeScriptTask', 'p43iframe'].forEach(function (id) {
            var f = document.getElementById(id);
            try { if (f && f.contentWindow && f.contentWindow.stReceive) f.contentWindow.stReceive(message); } catch (e) { console.log(e); }
        });
    };
    obj.stChanged = function () { pluginHandler.scripttask.stReply(null, { changed: true }); };

    /* ---------------------------------------------------------------- lifecycle */

    obj.server_startup = function () {
        registerPermissions();
        obj.db = fresh('db.js').CreateDB(obj.meshServer);
        ensureShared().catch(logError('setup'));
        obj.timer = setInterval(() => {
            const active = obj.meshServer.pluginHandler.plugins.scripttask;
            if (active !== obj) { clearInterval(obj.timer); obj.db.close(); return; } // disabled, deleted or reloaded
            obj.tick().catch(logError('queue run'));
        }, 20000);
    };

    const logError = what => e => console.log('PLUGIN: ScriptTask: ' + what + ' failed:', e && e.stack || e);

    async function ensureShared() {
        const found = await obj.db.find({ type: 'folder', path: 'Shared' });
        if (!found.length) await obj.db.insert({ type: 'folder', name: 'Shared', path: 'Shared' });
    }

    let changeTimer = null;
    function changed() { // tells open pages to re-fetch; carries no data
        if (changeTimer) return;
        changeTimer = setTimeout(() => {
            changeTimer = null;
            obj.meshServer.DispatchEvent(['*', 'server-users'], obj, { nolog: true, action: 'plugin', plugin: 'scripttask', pluginaction: 'stChanged' });
        }, 300);
    }

    /* ---------------------------------------------------------------- users, devices, rights */

    const isAdmin = user => (user.siteadmin >>> 0) === 0xFFFFFFFF;
    // Fail closed: MeshCentral allows everything for a plugin whose permissions are not registered.
    const canEdit = user => isAdmin(user) || (typeof parent.getPluginPermissions === 'function' && parent.getPluginPermissions('scripttask') != null &&
        parent.checkPluginPermission(user, 'scripttask', 'can_edit_library') === true);
    const getUser = id => (id && web().users[id]) || null;
    const userByName = (name) => {
        const m = Object.values(web().users).filter(u => u.name === name);
        return m.length === 1 ? m[0] : null;
    };
    const hasRights = (user, node) => user != null && node.domain === user.domain && (web().GetNodeRights(user, node.meshid, node._id) & REMOTECOMMAND) !== 0;

    function allNodes() {
        return new Promise((resolve, reject) => obj.meshServer.db.GetAllType('node', (err, docs) => err ? reject(err) : resolve(docs || [])));
    }
    async function nodesFor(user) { return user ? (await allNodes()).filter(n => hasRights(user, n)) : []; }
    const platform = node => S.platformOfAgent(node.agent && node.agent.id);

    function matches(targets, node) {
        return targets.some(t => (t.type === 'all') || (t.type === 'node' && t.id === node._id) ||
            (t.type === 'mesh' && t.id === node.meshid) || (t.type === 'tag' && Array.isArray(node.tags) && node.tags.indexOf(t.id) >= 0));
    }

    function cleanTargets(targets) {
        if (!Array.isArray(targets)) fail('Choose where to run.');
        const clean = targets.filter(t => t && ['all', 'node', 'mesh', 'tag'].indexOf(t.type) >= 0 && (t.type === 'all' || (typeof t.id === 'string' && t.id.length < 256)))
            .map(t => t.type === 'all' ? { type: 'all' } : { type: t.type, id: t.id });
        if (!clean.length) fail('Choose at least one device, group or tag.');
        return clean.slice(0, 2000);
    }

    /* ---------------------------------------------------------------- jobs */

    async function getRunnable(id) {
        const s = await obj.db.get(id);
        if (!s || s.type !== 'script') fail('That script no longer exists.');
        return s;
    }

    /** Queue a script on nodes, skipping devices it cannot run on and (for schedules) ones still busy with it. */
    async function queueJobs(script, nodes, user, scheduleId) {
        const busy = new Set();
        if (scheduleId) (await obj.db.find({ type: 'job', jobSchedule: scheduleId, completeTime: null })).forEach(j => busy.add(j.node));
        const result = { queued: 0, skipped: 0, waiting: 0, nodes: [] };
        for (const node of nodes) {
            if (!S.resolveScriptId(script, platform(node))) { result.skipped++; continue; }
            if (busy.has(node._id)) { result.waiting++; result.nodes.push(node._id); continue; }
            await obj.db.insert({
                type: 'job', node: node._id, scriptId: script._id, scriptName: script.name, resolvedScriptId: null,
                queueTime: now(), dontQueueUntil: now(), dispatchTime: null, completeTime: null,
                returnVal: null, errorVal: null, runBy: user.name, userId: user._id, jobSchedule: scheduleId || null
            });
            result.queued++; result.nodes.push(node._id);
        }
        return result;
    }

    async function replaceVars(job, resolved, agent) {
        const names = [...new Set((resolved.content.match(/#[A-Za-z0-9_:]+#/g) || []).map(v => v.slice(1, -1)))];
        if (!names.length) return null;
        const rank = v => v.scope === 'global' ? 0 : v.scope === 'script' ? (v.scopeTarget === resolved._id ? 2 : 1) : v.scope === 'mesh' ? 3 : 4;
        const applies = v => v.scope === 'global' || (v.scope === 'script' && (v.scopeTarget === job.scriptId || v.scopeTarget === resolved._id)) ||
            (v.scope === 'mesh' && v.scopeTarget === agent.dbMeshKey) || (v.scope === 'node' && v.scopeTarget === job.node);
        const out = {};
        (await obj.db.find({ type: 'variable' })).filter(v => names.indexOf(v.name) >= 0 && applies(v))
            .sort((a, b) => rank(a) - rank(b)).forEach(v => { out[v.name] = v.value; });
        out['GBL:meshId'] = agent.dbMeshKey;
        out['GBL:nodeId'] = job.node;
        out['GBL:runBy'] = job.runBy || 'unknown';
        return out;
    }

    async function dispatch() {
        const agents = web().wsagents;
        const jobs = (await obj.db.find({ type: 'job', completeTime: null }))
            .filter(j => agents[j.node] && (!j.dontQueueUntil || j.dontQueueUntil <= now()) && (!j.dispatchTime || now() - j.dispatchTime >= 55));
        if (!jobs.length) return;
        const nodes = new Map((await allNodes()).map(n => [n._id, n]));
        for (const job of jobs) {
            const finish = async msg => { await obj.db.update(job._id, { completeTime: now(), errorVal: msg }); changed(); };
            const node = nodes.get(job.node);
            const user = job.userId ? getUser(job.userId) : userByName(job.runBy);
            if (!node || !hasRights(user, node)) { await finish('Not run: the user who queued this no longer has Remote Command rights on the device.'); continue; }
            const item = await obj.db.get(job.scriptId);
            const resolvedId = S.resolveScriptId(item, platform(node));
            const resolved = resolvedId && await obj.db.get(resolvedId);
            if (!resolved) { await finish('Not run: no script file is available for this device\'s operating system.'); continue; }
            const dispatchTime = now();
            const message = {
                action: 'plugin', plugin: 'scripttask', pluginaction: 'triggerJob', jobId: job._id, scriptId: resolved._id,
                replaceVars: await replaceVars(job, resolved, agents[job.node]), scriptHash: resolved.contentHash, dispatchTime
            };
            await obj.db.update(job._id, { dispatchTime, resolvedScriptId: resolved._id });
            try { agents[job.node].send(JSON.stringify(message)); } catch (e) { }
            changed();
        }
    }

    /* ---------------------------------------------------------------- schedules */

    /** Load schedules, converting any saved by ScriptTask 0.0.x. */
    async function getSchedules(query) {
        const list = await obj.db.find(Object.assign({ type: 'jobSchedule' }, query));
        for (const s of list) {
            if (s.spec) continue;
            const owner = userByName(s.scheduledBy);
            const conv = Object.assign(S.fromLegacy(s, now()), {
                targets: [{ type: 'node', id: s.node }], userId: owner ? owner._id : null,
                domain: s.node.split('/')[1], enabled: owner != null, doneNodes: []
            });
            await obj.db.update(s._id, conv);
            Object.assign(s, conv);
        }
        return list;
    }

    async function fire(schedule) {
        const user = getUser(schedule.userId);
        const script = await obj.db.get(schedule.scriptId);
        if (!script || !user) { await obj.db.update(schedule._id, { enabled: false }); return null; }
        let nodes = (await nodesFor(user)).filter(n => matches(schedule.targets, n));
        const set = {};
        if (schedule.spec.mode === 'perdevice') {
            const done = new Set(schedule.doneNodes || []);
            nodes = nodes.filter(n => !done.has(n._id));
        }
        const result = await queueJobs(script, nodes, user, schedule._id);
        if (schedule.spec.mode === 'perdevice') {
            if (result.queued) { set.doneNodes = (schedule.doneNodes || []).concat(result.nodes); set.lastRun = now(); }
        } else { set.lastRun = now(); }
        if (Object.keys(set).length) { await obj.db.update(schedule._id, set); changed(); }
        return result;
    }

    async function runDueSchedules() {
        for (const s of await getSchedules()) {
            if (!s.enabled) continue;
            try {
                if (s.nextRun != null && s.nextRun > now()) continue;
                if (s.nextRun != null) await fire(s);
                const next = s.nextRun == null ? null : S.nextAfter(s.spec, Math.max(now(), s.nextRun));
                if (next == null) { await obj.db.remove(s._id); changed(); } // finished; queued jobs stay
                else await obj.db.update(s._id, { nextRun: next });
            } catch (e) { logError('schedule ' + s._id)(e); }
        }
    }

    let lastCleanup = 0;
    obj.tick = () => locked(async () => {
        await runDueSchedules();
        await dispatch();
        if (now() - lastCleanup > 3600) {
            lastCleanup = now();
            const old = (await obj.db.find({ type: 'job' })).filter(j => j.completeTime && j.completeTime < now() - 90 * 86400);
            for (const j of old) await obj.db.remove(j._id);
        }
    });

    /* ---------------------------------------------------------------- script library */

    function cleanName(name) {
        const n = String(name || '').trim();
        if (!n || n.length > 100 || /[\/\\\x00-\x1f]/.test(n)) fail('Names must be 1 to 100 characters without slashes.');
        return n;
    }
    async function folderPath(id) {
        const f = id ? await obj.db.get(id) : null;
        return f ? f.path : 'Shared';
    }
    const inFolder = (item, path) => item.path === path || item.path.indexOf(path + '/') === 0;
    const library = async () => (await obj.db.find({ type: 'script' })).concat(await obj.db.find({ type: 'folder' }));

    /** Move/rename a folder together with everything below it. */
    async function relocateFolder(folder, newPath, name) {
        const items = await library();
        if (items.some(i => i.type === 'folder' && i.path === newPath && i._id !== folder._id)) fail('A folder with that name already exists there.');
        for (const i of items) {
            if (i._id !== folder._id && inFolder(i, folder.path)) await obj.db.update(i._id, { path: newPath + i.path.slice(folder.path.length) });
        }
        await obj.db.update(folder._id, { path: newPath, name });
    }

    async function saveScript(c) {
        const existing = c.id ? await getRunnable(c.id) : null;
        const doc = { name: cleanName(c.name), filetype: existing ? existing.filetype : c.filetype };
        if (doc.filetype === 'multi') {
            doc.platforms = {};
            for (const os of ['windows', 'linux', 'macos']) {
                const id = c.platforms && c.platforms[os];
                if (!id) continue;
                const s = await getRunnable(id);
                if (!S.resolveScriptId(s, os) || s.filetype === 'multi') fail(s.name + ' cannot run on ' + os + '.');
                doc.platforms[os] = s._id;
            }
            if (!Object.keys(doc.platforms).length) fail('Choose a script for at least one operating system.');
            doc.content = '';
        } else {
            if (FILETYPES.indexOf(doc.filetype) < 0) fail('Accepted file types are .ps1, .bat and bash scripts.');
            let content = String(c.content == null ? '' : c.content);
            if (content.length > MAX_CONTENT) fail('Scripts are limited to 1 MB.');
            content = content.replace(/\r\n?/g, '\n');
            if (doc.filetype === 'bat') content = content.replace(/\n/g, '\r\n');
            doc.content = content;
        }
        doc.contentHash = crypto.createHash('sha384').update(doc.content).digest('hex');
        if (existing) {
            await obj.db.update(existing._id, doc);
            for (const j of await obj.db.find({ type: 'job', scriptId: existing._id })) await obj.db.update(j._id, { scriptName: doc.name });
            return existing._id;
        }
        return obj.db.insert(Object.assign(doc, { type: 'script', path: await folderPath(c.folderId) }));
    }

    async function deleteItem(id) {
        const item = await obj.db.get(id);
        if (!item || (item.type !== 'script' && item.type !== 'folder')) fail('Item not found.');
        if (item.type === 'folder' && item.path === 'Shared') fail('The Shared folder cannot be deleted.');
        const items = await library();
        const doomed = item.type === 'folder' ? items.filter(i => inFolder(i, item.path)) : [item];
        const ids = new Set(doomed.map(i => i._id));
        const bundle = items.find(i => i.filetype === 'multi' && !ids.has(i._id) && Object.values(i.platforms || {}).some(x => ids.has(x)));
        if (bundle) fail('Still used by the OS bundle "' + bundle.name + '". Change or delete the bundle first.');
        for (const i of doomed) {
            for (const s of await getSchedules({ scriptId: i._id })) await deleteSchedule(s);
            await obj.db.removeWhere({ type: 'job', scriptId: i._id, completeTime: null });
            await obj.db.remove(i._id);
        }
    }

    async function deleteSchedule(s) {
        await obj.db.removeWhere({ type: 'job', jobSchedule: s._id, completeTime: null });
        await obj.db.remove(s._id);
    }

    async function ownSchedule(user, id) {
        const s = (await getSchedules()).find(x => x._id === id);
        if (!s || s.domain !== user.domain) fail('Schedule not found.');
        if (!isAdmin(user) && s.userId !== user._id) fail('Only the schedule\'s owner or a site administrator can change it.');
        return s;
    }

    /* ---------------------------------------------------------------- variables */

    /** May this user see and change a variable of this scope? */
    function variableAllowed(user, v, nodes) {
        if (v.scope === 'global' || v.scope === 'script') return canEdit(user);
        if (v.scope === 'mesh') return (web().GetMeshRights(user, v.scopeTarget) & REMOTECOMMAND) !== 0;
        if (v.scope === 'node') return nodes.some(n => n._id === v.scopeTarget);
        return false;
    }

    /* ---------------------------------------------------------------- requests from the browser */

    const api = {
        async init(user) {
            const nodes = await nodesFor(user);
            if (!nodes.length && !canEdit(user) && !web().GetAllMeshIdWithRights(user, REMOTECOMMAND).length) fail('ScriptTask needs the Remote Command permission on at least one device or group.');
            const meshes = {};
            web().GetAllMeshWithRights(user, REMOTECOMMAND).forEach(m => { if (m.mtype === 2) meshes[m._id] = m.name; });
            nodes.forEach(n => { const m = web().meshes[n.meshid]; if (m) meshes[n.meshid] = m.name; });
            const tree = (await library()).map(i => ({ _id: i._id, type: i.type, name: i.name, path: i.path, filetype: i.filetype, platforms: i.platforms }));
            return {
                canEdit: canEdit(user), isAdmin: isAdmin(user), userId: user._id, tree,
                meshes: Object.keys(meshes).map(id => ({ id, name: meshes[id] })),
                nodes: nodes.map(n => ({ id: n._id, name: n.name, meshid: n.meshid, tags: n.tags || [], os: platform(n), online: web().wsagents[n._id] != null }))
            };
        },

        async view(user, c) { // schedules, history and variables in one round trip
            const nodes = await nodesFor(user);
            const visible = new Map(nodes.map(n => [n._id, n]));
            const node = c.nodeId ? visible.get(c.nodeId) : null;

            const schedules = [];
            for (const s of await getSchedules()) {
                if (s.domain !== user.domain) continue;
                const hit = nodes.filter(n => matches(s.targets, n));
                if (!isAdmin(user) && s.userId !== user._id && !hit.length) continue;
                const owner = getUser(s.userId);
                schedules.push({
                    _id: s._id, scriptId: s.scriptId, targets: s.targets, spec: s.spec, nextRun: s.nextRun, lastRun: s.lastRun || null,
                    enabled: s.enabled, owner: owner ? owner.name : (s.scheduledBy || 'deleted user'), mine: isAdmin(user) || s.userId === user._id,
                    count: hit.length, onNode: node != null && matches(s.targets, node)
                });
            }

            const query = { type: 'job' };
            if (c.historyOf === 'node' && c.nodeId) query.node = c.nodeId;
            if (c.historyOf === 'script' && c.scriptId) query.scriptId = c.scriptId;
            const history = (await obj.db.find(query, { queueTime: -1 }, 2000)).filter(j => visible.has(j.node)).slice(0, 200)
                .map(j => ({ _id: j._id, node: j.node, scriptName: j.scriptName, runBy: j.runBy, queueTime: j.queueTime, dispatchTime: j.dispatchTime, completeTime: j.completeTime, returnVal: j.returnVal, errorVal: j.errorVal }));

            const variables = (await obj.db.find({ type: 'variable' })).filter(v => variableAllowed(user, v, nodes));
            return { schedules, history, variables };
        },

        async getScript(user, c) {
            const s = await getRunnable(c.id);
            return { _id: s._id, name: s.name, filetype: s.filetype, content: s.content, platforms: s.platforms };
        },

        async preview(user, c) {
            const script = c.scriptId ? await getRunnable(c.scriptId) : null;
            const nodes = (await nodesFor(user)).filter(n => matches(cleanTargets(c.targets), n));
            const runnable = script ? nodes.filter(n => S.resolveScriptId(script, platform(n))).length : nodes.length;
            const next = [];
            let error = null;
            if (c.spec && c.spec.mode !== 'perdevice') {
                try {
                    const spec = S.cleanSpec(c.spec, now());
                    for (let t = S.firstRun(spec, now()); t != null && next.length < 3; t = S.nextAfter(spec, t)) next.push(t);
                } catch (e) { error = e.message; }
            }
            return { matched: nodes.length, runnable, next, error };
        },

        async run(user, c) {
            const script = await getRunnable(c.scriptId);
            const targets = cleanTargets(c.targets);
            const nodes = (await nodesFor(user)).filter(n => matches(targets, n));
            if (!nodes.length) fail('No matching devices where you have Remote Command rights.');
            const r = await queueJobs(script, nodes, user, null);
            await dispatch();
            return { queued: r.queued, skipped: r.skipped };
        },

        async saveSchedule(user, c) {
            const script = await getRunnable(c.scriptId);
            const targets = cleanTargets(c.targets);
            const spec = S.cleanSpec(c.spec, now());
            const existing = c.id ? await ownSchedule(user, c.id) : null;
            // A schedule runs with its owner's rights; editing someone else's takes it over.
            if (!(await nodesFor(user)).some(n => matches(targets, n)) && targets.some(t => t.type === 'node')) fail('No matching devices where you have Remote Command rights.');
            const nextRun = S.firstRun(spec, now());
            if (nextRun == null) fail('This schedule would never run. Check the end time.');
            const doc = { type: 'jobSchedule', scriptId: script._id, targets, spec, nextRun, userId: user._id, scheduledBy: user.name, domain: user.domain, enabled: true };
            if (existing) {
                await obj.db.removeWhere({ type: 'job', jobSchedule: existing._id, completeTime: null });
                const keep = existing.scriptId === script._id && spec.mode === 'perdevice';
                await obj.db.update(existing._id, Object.assign(doc, { doneNodes: keep ? (existing.doneNodes || []) : [] }));
            } else {
                await obj.db.insert(Object.assign(doc, { lastRun: null, doneNodes: [] }));
            }
            await runDueSchedules();
            await dispatch();
        },

        async setScheduleEnabled(user, c) {
            const s = await ownSchedule(user, c.id);
            const set = { enabled: c.enabled === true };
            if (set.enabled) {
                if (!getUser(s.userId)) Object.assign(set, { userId: user._id, scheduledBy: user.name });
                if (s.spec.mode !== 'once') set.nextRun = S.firstRun(s.spec, now());
            } else {
                await obj.db.removeWhere({ type: 'job', jobSchedule: s._id, completeTime: null });
            }
            await obj.db.update(s._id, set);
        },

        async runSchedule(user, c) {
            const s = await ownSchedule(user, c.id);
            const owner = getUser(s.userId);
            if (!owner) fail('The owner of this schedule no longer exists. Edit and save it to take it over.');
            const script = await getRunnable(s.scriptId);
            const r = await queueJobs(script, (await nodesFor(owner)).filter(n => matches(s.targets, n)), owner, s._id);
            await obj.db.update(s._id, { lastRun: now() });
            await dispatch();
            return { queued: r.queued, skipped: r.skipped, waiting: r.waiting };
        },

        async deleteSchedule(user, c) { await deleteSchedule(await ownSchedule(user, c.id)); },

        async cancelJob(user, c) {
            const job = await obj.db.get(c.id);
            if (!job || job.type !== 'job' || job.completeTime) fail('That job is no longer pending.');
            if (!(await nodesFor(user)).some(n => n._id === job.node)) fail('Access denied.');
            await obj.db.update(job._id, { completeTime: now(), errorVal: 'Cancelled by ' + user.name });
        },

        async saveScript(user, c) { mustEdit(user); return { id: await saveScript(c) }; },

        async newFolder(user, c) {
            mustEdit(user);
            const name = cleanName(c.name);
            const path = (await folderPath(c.folderId)) + '/' + name;
            if ((await obj.db.find({ type: 'folder', path })).length) fail('A folder with that name already exists there.');
            await obj.db.insert({ type: 'folder', name, path });
        },

        async rename(user, c) {
            mustEdit(user);
            const item = await obj.db.get(c.id);
            const name = cleanName(c.name);
            if (item && item.type === 'script') {
                await obj.db.update(item._id, { name });
                for (const j of await obj.db.find({ type: 'job', scriptId: item._id })) await obj.db.update(j._id, { scriptName: name });
            } else if (item && item.type === 'folder' && item.path !== 'Shared') {
                await relocateFolder(item, item.path.replace(/[^\/]+$/, () => name), name);
            } else fail('That item cannot be renamed.');
        },

        async move(user, c) {
            mustEdit(user);
            const item = await obj.db.get(c.id), to = await obj.db.get(c.folderId);
            if (!item || !to || to.type !== 'folder') fail('Choose a destination folder.');
            if (item.type === 'script') await obj.db.update(item._id, { path: to.path });
            else if (item.type === 'folder' && item.path !== 'Shared' && !inFolder(to, item.path)) await relocateFolder(item, to.path + '/' + item.name, item.name);
            else fail('That folder cannot be moved there.');
        },

        async deleteItem(user, c) { mustEdit(user); await deleteItem(c.id); },

        async saveVariable(user, c) {
            const name = String(c.name || '').trim();
            if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) fail('Variable names use letters, numbers and underscores.');
            const v = { name, scope: c.scope, scopeTarget: c.scope === 'global' ? null : String(c.scopeTarget || ''), value: String(c.value == null ? '' : c.value).slice(0, 10000) };
            const nodes = await nodesFor(user);
            if (!variableAllowed(user, v, nodes)) fail('You are not allowed to set a variable with that scope.');
            if (c.id) {
                const old = await obj.db.get(c.id);
                if (!old || old.type !== 'variable' || !variableAllowed(user, old, nodes)) fail('Access denied.');
                await obj.db.update(c.id, v);
            } else await obj.db.insert(Object.assign({ type: 'variable' }, v));
        },

        async deleteVariable(user, c) {
            const old = await obj.db.get(c.id);
            if (!old || old.type !== 'variable' || !variableAllowed(user, old, await nodesFor(user))) fail('Access denied.');
            await obj.db.remove(old._id);
        }
    };

    function mustEdit(user) { if (!canEdit(user)) fail('You do not have permission to change the script library.'); }

    const READONLY = ['init', 'view', 'getScript', 'preview'];

    async function userRequest(command, session) {
        const reply = body => { try { session.send(Object.assign({ action: 'plugin', plugin: 'scripttask', method: 'stReply', reqid: command.reqid }, body)); } catch (e) { } };
        const name = command.pluginaction;
        if (!Object.prototype.hasOwnProperty.call(api, name)) return;
        try {
            const user = getUser(session.user._id);
            if (!user) fail('Not signed in.');
            // Everything except init needs the same minimum rights as init.
            if (!canEdit(user) && !web().GetAllMeshIdWithRights(user, REMOTECOMMAND).length && !(await nodesFor(user)).length) fail('ScriptTask needs the Remote Command permission on at least one device or group.');
            const data = READONLY.indexOf(name) >= 0 ? await api[name](user, command) : await locked(() => api[name](user, command));
            reply({ ok: true, data: data || {} });
            if (READONLY.indexOf(name) < 0) changed();
        } catch (e) {
            if (!e.expected) logError(name)(e);
            reply({ ok: false, error: e.message || 'Unexpected error' });
        }
    }

    /* ---------------------------------------------------------------- messages from agents */

    // Agents are not trusted: they may only fetch and finish jobs queued for their own device.
    async function agentRequest(command, agent) {
        const node = agent.dbNodeKey;
        if (command.pluginaction === 'getScript') {
            const job = (await obj.db.find({ type: 'job', node, completeTime: null })).find(j => j.resolvedScriptId === command.scriptId);
            if (!job) return;
            const s = await obj.db.get(command.scriptId);
            if (s) agent.send(JSON.stringify({ action: 'plugin', plugin: 'scripttask', pluginaction: 'cacheScript', nodeid: node, rights: true, sessionid: true, script: s }));
        } else if (command.pluginaction === 'jobComplete') {
            const job = await obj.db.get(command.jobId);
            if (!job || job.type !== 'job' || job.node !== node || job.completeTime) return;
            const text = v => v == null ? null : String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, MAX_OUTPUT);
            await obj.db.update(job._id, { completeTime: now(), returnVal: text(command.retVal), errorVal: text(command.errVal) });
            changed();
        } else if (command.pluginaction === 'clearAllPendingJobs') {
            await obj.db.removeWhere({ type: 'job', node, completeTime: null });
            changed();
        }
    }

    obj.serveraction = function (command, session) {
        if (session.user) userRequest(command, session).catch(logError('request'));
        else if (session.dbNodeKey) agentRequest(command, session).catch(logError('agent message'));
    };

    /* ---------------------------------------------------------------- HTTP */

    obj.handleAdminReq = function (req, res, user) {
        if (req.query.include == 1) {
            const files = { 'app.js': 'text/javascript', 'app.css': 'text/css' };
            if (!Object.prototype.hasOwnProperty.call(files, req.query.path)) return res.sendStatus(404);
            res.contentType(files[req.query.path]);
            return res.sendFile(__dirname + '/includes/' + req.query.path);
        }
        if (req.query.dl != null) {
            if (!canEdit(user) && !web().GetAllMeshIdWithRights(user, REMOTECOMMAND).length) return res.sendStatus(401);
            return obj.db.get(String(req.query.dl)).then(f => {
                if (!f || f.type !== 'script') return res.sendStatus(404);
                res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(f.name));
                res.setHeader('Content-Type', 'text/plain; charset=utf-8');
                res.send(f.content);
            }).catch(e => { logError('download')(e); res.sendStatus(500); });
        }
        res.render(obj.VIEWS + 'app', { version: require(__dirname + '/config.json').version });
    };

    return obj;
};
