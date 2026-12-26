/* ScriptTask UI. Runs in an iframe inside MeshCentral (device tab or My Server > Plugins)
   and borrows the host page's stylesheets, theme and dialogs so it looks like part of it. */
(function () {
'use strict';
var host = window.parent;
var doc = document;
var root = doc.getElementById('st');
var deviceTab = window.frameElement != null && window.frameElement.id === 'pluginIframeScriptTask';
var nodeId = deviceTab && host.currentNode ? host.currentNode._id : null;
var modern = !!host.document.getElementById('theme-stylesheet');

var lib = null;           // init data: tree, devices, groups
var data = { schedules: [], history: [], variables: [] };
var sel = read('sel', null), tab = read('tab', 'schedules'), historyOf = deviceTab ? 'node' : 'all';
var onlyNode = read('onlyNode', true), collapsed = read('collapsed', {});
var editing = false, expanded = {}, pending = {}, seq = 0;

function read(k, d) { try { var v = localStorage.getItem('scripttask.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function save(k, v) { try { localStorage.setItem('scripttask.' + k, JSON.stringify(v)); } catch (e) { } }

/* ------------------------------------------------------------ look like the host page */
function syncTheme() {
    var wanted = [].map.call(host.document.querySelectorAll('link[rel=stylesheet]'), function (l) { return l.href; });
    var have = [].slice.call(doc.querySelectorAll('link[data-host]'));
    if (wanted.join() !== have.map(function (l) { return l.href; }).join()) {
        var mine = doc.querySelector('link[href*="app.css"]');
        wanted.forEach(function (href) {
            var l = doc.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.setAttribute('data-host', '1');
            doc.head.insertBefore(l, mine);
        });
        have.forEach(function (l) { l.remove(); });
    }
    var h = host.document.documentElement;
    ['data-bs-theme', 'data-theme'].forEach(function (a) { if (h.getAttribute(a) != null) doc.documentElement.setAttribute(a, h.getAttribute(a)); });
    var night = host.document.body.classList.contains('night') || h.getAttribute('data-bs-theme') === 'dark';
    doc.body.className = (modern ? 'modern' : 'classic') + (night ? ' night' : '') + (deviceTab ? ' devicetab' : '');
}
syncTheme();
var observer = new MutationObserver(syncTheme);
observer.observe(host.document.documentElement, { attributes: true });
observer.observe(host.document.body, { attributes: true, attributeFilter: ['class'] });
observer.observe(host.document.head, { subtree: true, childList: true, attributes: true, attributeFilter: ['href'] });
window.addEventListener('pagehide', function () { observer.disconnect(); });

if (deviceTab) {
    var resize = function () { window.frameElement.style.height = Math.max(520, root.scrollHeight + 24) + 'px'; };
    new ResizeObserver(resize).observe(root);
}

/* ------------------------------------------------------------ server */
function call(action, args) {
    return new Promise(function (resolve, reject) {
        var id = Date.now() + '-' + (++seq);
        pending[id] = { resolve: resolve, reject: reject };
        host.meshserver.send(Object.assign({}, args, { action: 'plugin', plugin: 'scripttask', pluginaction: action, reqid: id }));
        setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('The server did not answer. Is the plugin loaded?')); } }, 20000);
    });
}
var refreshTimer = null;
window.stReceive = function (m) {
    if (m.changed) { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 250); return; }
    var p = pending[m.reqid];
    if (!p) return;
    delete pending[m.reqid];
    if (m.ok) p.resolve(m.data); else p.reject(new Error(m.error));
};
function refresh() {
    return call('init').then(function (l) {
        lib = l;
        if (!item(sel)) sel = null;
        return call('view', { nodeId: nodeId, historyOf: historyOf === 'all' ? null : historyOf, scriptId: sel });
    }).then(function (v) { data = v; if (!editing) render(); });
}

/* ------------------------------------------------------------ helpers */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function $(s, el) { return (el || root).querySelector(s); }
function $$(s, el) { return [].slice.call((el || root).querySelectorAll(s)); }
function item(id) { return lib && lib.tree.find(function (i) { return i._id === id; }); }
function scripts() { return lib.tree.filter(function (i) { return i.type === 'script'; }).sort(function (a, b) { return a.name.localeCompare(b.name); }); }
function node(id) { return lib.nodes.find(function (n) { return n.id === id; }); }
function when(t) { return t ? esc(new Date(t * 1000).toLocaleString()) : '—'; }
function btn(act, label, cls, extra) { return '<button type="button" class="btn btn-sm ' + (cls || 'btn-secondary') + '" data-act="' + act + '" ' + (extra || '') + '>' + label + '</button>'; }
function link(act, label, id) { return '<a href="#" role="button" data-act="' + act + '" data-id="' + esc(id) + '">' + label + '</a>'; }
function options(list, value) { return list.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === value ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join(''); }
function duration(sec) {
    var out = [];
    [[604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']].forEach(function (u) {
        var c = Math.floor(sec / u[0]); if (c) { out.push(c + ' ' + u[1] + (c > 1 ? 's' : '')); sec -= c * u[0]; }
    });
    return out.join(' ');
}
function shortDuration(sec) {
    var u = [[604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']], out = '';
    u.forEach(function (x) { var c = Math.floor(sec / x[0]); if (c) { out += c + x[1] + ' '; sec -= c * x[0]; } });
    return out.trim();
}
function notice(text, bad) {
    var n = $('#stNotice'); if (!n) return;
    n.textContent = text || ''; n.className = text ? (bad ? 'alert alert-danger st-bad' : 'alert alert-success st-good') : '';
}
function failed(e) { notice(e.message, true); }
function done(text) { return function (r) { return refresh().then(function () { notice(typeof text === 'function' ? text(r) : text); }); }; }
function queuedText(r) {
    return 'Queued on ' + r.queued + ' device(s).' + (r.waiting ? ' ' + r.waiting + ' still busy with the previous run.' : '') +
        (r.skipped ? ' Skipped ' + r.skipped + ' device(s) this script cannot run on.' : '');
}

/* MeshCentral's own dialog, in either UI */
function dialog(title, html, onOk) {
    var ok = function () { onOk(function (id) { var e = host.document.getElementById(id); return e ? e.value : null; }); };
    if (modern && typeof host.showModal === 'function') {
        host.setModalContent('xxAddAgent', esc(title), html);
        host.showModal('xxAddAgentModal', 'idx_dlgOkButton', ok);
    } else {
        host.setDialogMode(2, esc(title), 3, ok, html);
    }
}
function confirmDialog(title, text, fn) { dialog(title, '<div>' + esc(text) + '</div>', fn); }
function promptDialog(title, label, value, fn) {
    dialog(title, '<div>' + esc(label) + '</div><input id="stPrompt" class="form-control" style="width:100%" maxlength="100" value="' + esc(value) + '">', function (v) { fn(v('stPrompt').trim()); });
}

/* ------------------------------------------------------------ main page */
function treeHtml() {
    var folders = lib.tree.filter(function (i) { return i.type === 'folder'; }).sort(function (a, b) { return a.path.localeCompare(b.path); });
    var out = '';
    folders.forEach(function (f) {
        var parts = f.path.split('/');
        if (folders.some(function (p) { return collapsed[p._id] && f.path.indexOf(p.path + '/') === 0; })) return;
        var depth = parts.length - 1;
        out += '<div class="st-item st-folder' + (sel === f._id ? ' st-sel' : '') + '" draggable="true" data-id="' + esc(f._id) + '" style="padding-left:' + (6 + depth * 16) + 'px">' +
            '<span class="st-arrow">' + (collapsed[f._id] ? '▸' : '▾') + '</span> <b>' + esc(f.name) + '</b></div>';
        if (collapsed[f._id]) return;
        scripts().filter(function (s) { return s.path === f.path; }).forEach(function (s) {
            out += '<div class="st-item' + (sel === s._id ? ' st-sel' : '') + '" draggable="true" data-id="' + esc(s._id) + '" style="padding-left:' + (24 + depth * 16) + 'px">' +
                esc(s.name) + ' <span class="st-type">' + (s.filetype === 'multi' ? 'per OS' : esc(s.filetype)) + '</span></div>';
        });
    });
    return out;
}

function toolbar() {
    var s = item(sel), script = s && s.type === 'script', off = function (b) { return b ? '' : 'disabled'; };
    var out = '';
    if (deviceTab) out += btn('runHere', 'Run on this device', 'btn-primary', off(script));
    out += btn('runOn', 'Run on…', deviceTab ? '' : 'btn-primary', off(script)) + btn('schedule', 'Schedule…', 'btn-primary', off(script));
    if (lib.canEdit) {
        out += '<span class="st-gap"></span>' + btn('newScript', 'New script') + btn('newBundle', 'New OS bundle') + btn('newFolder', 'New folder') +
            '<label class="btn btn-sm btn-secondary">Upload<input type="file" id="stFiles" multiple hidden></label>' +
            btn('edit', 'Edit', '', off(script)) + btn('rename', 'Rename', '', off(s && s.name !== 'Shared')) + btn('delete', 'Delete', '', off(s && s.path !== 'Shared' || script));
    } else {
        out += '<span class="st-gap"></span>' + btn('edit', 'View', '', off(script));
    }
    out += btn('download', 'Download', '', off(script && s.filetype !== 'multi'));
    return out;
}

function targetText(targets) {
    return targets.map(function (t) {
        if (t.type === 'all') return 'All my devices';
        if (t.type === 'tag') return 'Tag: ' + t.id;
        if (t.type === 'mesh') { var m = lib.meshes.find(function (x) { return x.id === t.id; }); return 'Group: ' + (m ? m.name : 'unknown'); }
        var n = node(t.id); return n ? n.name : 'Unknown device';
    }).join(', ');
}
function specText(s) {
    if (s.mode === 'once') return 'Once';
    if (s.mode === 'interval') return 'Every ' + duration(s.every);
    if (s.mode === 'perdevice') return 'Once per device, including new ones';
    var names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return (s.days.length === 7 ? 'Daily' : s.days.map(function (d) { return names[d]; }).join(', ')) + ' at ' + s.times.join(', ') +
        (s.everyWeeks > 1 ? ', every ' + s.everyWeeks + ' weeks' : '') + ' (' + s.tz + ')';
}

function schedulesHtml() {
    var list = data.schedules.filter(function (s) { return !(deviceTab && onlyNode) || s.onNode; });
    var out = deviceTab ? '<label class="st-check"><input type="checkbox" class="form-check-input" id="stOnlyNode"' + (onlyNode ? ' checked' : '') + '> Only schedules that include this device</label>' : '';
    if (!list.length) return out + '<div class="st-empty">No schedules. Select a script, then choose Schedule.</div>';
    out += '<table class="table table-sm table-hover st-table"><thead><tr><th>Script</th><th>Runs on</th><th>Repeats</th><th>Next run</th><th>Last run</th><th>Owner</th><th></th></tr></thead><tbody>';
    list.forEach(function (s) {
        var sc = item(s.scriptId);
        out += '<tr' + (s.enabled ? '' : ' class="st-off"') + '><td>' + esc(sc ? sc.name : 'deleted script') + '</td>' +
            '<td>' + esc(targetText(s.targets)) + '<div class="st-sub">' + s.count + ' device(s) now</div></td>' +
            '<td>' + esc(specText(s.spec)) + (s.spec.endAt ? '<div class="st-sub">until ' + when(s.spec.endAt) + '</div>' : '') + '</td>' +
            '<td>' + (!s.enabled ? 'Paused' : s.spec.mode === 'perdevice' && s.spec.startAt * 1000 < Date.now() ? 'When a new device appears' : when(s.nextRun)) + '</td>' +
            '<td>' + when(s.lastRun) + '</td><td>' + esc(s.owner) + '</td><td class="st-actions">' +
            (s.mine ? link('editSchedule', 'Edit', s._id) + link(s.enabled ? 'pause' : 'resume', s.enabled ? 'Pause' : 'Resume', s._id) + link('runSchedule', 'Run now', s._id) + link('deleteSchedule', 'Delete', s._id) : '') +
            '</td></tr>';
    });
    return out + '</tbody></table>';
}

function historyHtml() {
    var choices = [['all', 'All devices']];
    if (deviceTab) choices.unshift(['node', 'This device']);
    choices.push(['script', 'Selected script']);
    var out = '<select class="form-select form-select-sm st-filter" id="stHistoryOf">' + options(choices, historyOf) + '</select>';
    if (historyOf === 'script' && !(item(sel) && item(sel).type === 'script')) return out + '<div class="st-empty">Select a script to see its history.</div>';
    if (!data.history.length) return out + '<div class="st-empty">Nothing has run yet.</div>';
    out += '<table class="table table-sm table-hover st-table"><thead><tr><th>Time</th><th>Device</th><th>Script</th><th>Run by</th><th>Status</th><th>Output</th></tr></thead><tbody>';
    data.history.forEach(function (j) {
        var n = node(j.node), status = j.errorVal != null ? 'Error' : j.completeTime ? 'Completed' : j.dispatchTime ? 'Running' : (n && n.online ? 'Queued' : 'Waiting for device');
        var text = j.errorVal != null ? j.errorVal : j.returnVal;
        if (text && /^\s*[\[{]/.test(text)) { try { text = JSON.stringify(JSON.parse(text), null, 2); } catch (e) { } }
        var long = text && (text.length > 160 || text.split('\n').length > 3);
        out += '<tr><td>' + when(j.completeTime || j.dispatchTime || j.queueTime) + '</td><td>' + esc(n ? n.name : j.node) + '</td><td>' + esc(j.scriptName) + '</td><td>' + esc(j.runBy) + '</td>' +
            '<td class="st-status-' + status.split(' ')[0] + '">' + status + (j.completeTime && j.dispatchTime ? '<div class="st-sub">' + Math.max(0, j.completeTime - j.dispatchTime) + 's</div>' : '') + '</td>' +
            '<td>' + (text != null ? '<pre class="st-out' + (long && !expanded[j._id] ? ' st-clip' : '') + '">' + esc(text) + '</pre>' + (long ? link('expand', expanded[j._id] ? 'Show less' : 'Show more', j._id) : '') : '') +
            (!j.completeTime ? link('cancelJob', 'Cancel', j._id) : '') + '</td></tr>';
    });
    return out + '</tbody></table>';
}

function variableTarget(v) {
    if (v.scope === 'global') return 'All';
    if (v.scope === 'script') { var s = item(v.scopeTarget); return s ? s.name : 'deleted script'; }
    if (v.scope === 'mesh') { var m = lib.meshes.find(function (x) { return x.id === v.scopeTarget; }); return m ? m.name : 'unknown group'; }
    var n = node(v.scopeTarget); return n ? n.name : 'unknown device';
}
function variablesHtml() {
    var out = '<div class="st-row">' + btn('newVar', 'New variable') + '<span class="st-sub">Write #name# in a script. Device beats group, group beats script, script beats global.</span></div>';
    if (!data.variables.length) return out + '<div class="st-empty">No variables.</div>';
    out += '<table class="table table-sm table-hover st-table"><thead><tr><th>Name</th><th>Value</th><th>Scope</th><th>Applies to</th><th></th></tr></thead><tbody>';
    data.variables.forEach(function (v) {
        out += '<tr><td>' + esc(v.name) + '</td><td>' + esc(v.value) + '</td><td>' + esc(v.scope === 'mesh' ? 'group' : v.scope === 'node' ? 'device' : v.scope) + '</td><td>' + esc(variableTarget(v)) + '</td>' +
            '<td class="st-actions">' + link('editVar', 'Edit', v._id) + link('deleteVar', 'Delete', v._id) + '</td></tr>';
    });
    return out + '</tbody></table>';
}

function render() {
    editing = false;
    var note = $('#stNotice'), noteText = note ? note.textContent : '', noteClass = note ? note.className : '';
    root.innerHTML = '<div class="st-bar">' + toolbar() + '</div><div id="stNotice"></div><div class="st-main"><div class="st-tree">' + treeHtml() + '</div><div class="st-content">' +
        '<ul class="nav nav-tabs st-tabs">' + [['schedules', 'Schedules'], ['history', 'History'], ['variables', 'Variables']].map(function (t) {
            return '<li class="nav-item"><a href="#" class="nav-link' + (tab === t[0] ? ' active' : '') + '" data-act="tab" data-id="' + t[0] + '">' + t[1] + '</a></li>';
        }).join('') + '</ul><div class="st-panel">' + (tab === 'schedules' ? schedulesHtml() : tab === 'history' ? historyHtml() : variablesHtml()) + '</div></div></div>';
    if (noteText) { $('#stNotice').textContent = noteText; $('#stNotice').className = noteClass; }
}

/* ------------------------------------------------------------ full page editors */
function editorPage(title, body, saveLabel, onSave) {
    editing = true;
    root.innerHTML = '<h5 class="st-title">' + esc(title) + '</h5><div id="stNotice"></div><div class="st-form">' + body + '</div><div class="st-bar">' +
        (onSave ? btn('save', saveLabel, 'btn-primary') : '') + btn('back', onSave ? 'Cancel' : 'Back') + '</div>';
    editorPage.save = onSave;
}
function field(label, html) { return '<div class="st-field"><div class="st-label">' + label + '</div><div>' + html + '</div></div>'; }

function scriptEditor(s) {
    var readOnly = !lib.canEdit;
    editorPage(s.id ? s.name : 'New script',
        field('Name', '<input class="form-control form-control-sm" id="fName" maxlength="100" value="' + esc(s.name) + '"' + (readOnly ? ' readonly' : '') + '>') +
        field('Type', s.id ? esc(s.filetype) : '<select class="form-select form-select-sm" id="fType">' + options([['bash', 'Bash (Linux, macOS)'], ['ps1', 'PowerShell'], ['bat', 'BAT (Windows)']], s.filetype) + '</select>') +
        '<textarea class="form-control st-code" id="fContent" spellcheck="false" wrap="off"' + (readOnly ? ' readonly' : '') + '>' + esc(s.content) + '</textarea>',
        'Save', readOnly ? null : function () {
            return call('saveScript', { id: s.id, folderId: s.folderId, name: $('#fName').value, filetype: s.id ? s.filetype : $('#fType').value, content: $('#fContent').value })
                .then(function (r) { sel = r.id; save('sel', sel); editing = false; return done('Script saved.')(); });
        });
}

function bundleEditor(b) {
    var choose = function (os) {
        var list = scripts().filter(function (s) { return s.filetype !== 'multi' && (os === 'windows' ? s.filetype !== 'bash' : s.filetype !== 'bat'); });
        return '<select class="form-select form-select-sm" data-os="' + os + '">' + options([['', '— do not run —']].concat(list.map(function (s) { return [s._id, s.path + '/' + s.name]; })), (b.platforms || {})[os] || '') + '</select>';
    };
    editorPage(b.id ? b.name : 'New OS bundle',
        '<p class="st-sub">One item that runs a different script file on each operating system. Run or schedule it like any script.</p>' +
        field('Name', '<input class="form-control form-control-sm" id="fName" maxlength="100" value="' + esc(b.name) + '">') +
        field('Windows', choose('windows')) + field('Linux / BSD', choose('linux')) + field('macOS', choose('macos')),
        'Save', !lib.canEdit ? null : function () {
            var platforms = {};
            $$('[data-os]').forEach(function (e) { platforms[e.getAttribute('data-os')] = e.value; });
            return call('saveScript', { id: b.id, folderId: b.folderId, name: $('#fName').value, filetype: 'multi', platforms: platforms })
                .then(function (r) { sel = r.id; save('sel', sel); editing = false; return done('Bundle saved.')(); });
        });
}

/* Target picker shared by "Run on…" and the schedule form */
function pickerHtml(targets) {
    var type = targets.length ? targets[0].type : 'mesh';
    var chosen = {}; targets.forEach(function (t) { chosen[t.type + '|' + t.id] = true; });
    var tags = {}; lib.nodes.forEach(function (n) { n.tags.forEach(function (t) { tags[t] = (tags[t] || 0) + 1; }); });
    targets.forEach(function (t) { if (t.type === 'tag' && !tags[t.id]) tags[t.id] = 0; });
    var lists = {
        mesh: lib.meshes.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (m) {
            return [m.id, m.name, lib.nodes.filter(function (n) { return n.meshid === m.id; }).length + ' device(s)'];
        }),
        tag: Object.keys(tags).sort().map(function (t) { return [t, t, tags[t] + ' device(s)']; }),
        node: lib.nodes.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (n) {
            return [n.id, n.name, (n.os || 'no agent') + (n.online ? '' : ', offline')];
        })
    };
    var out = '<div class="st-row">' + [['mesh', 'Device groups'], ['tag', 'Tags'], ['node', 'Devices'], ['all', 'All my devices']].map(function (t) {
        return '<label class="st-check"><input type="radio" class="form-check-input" name="ttype" value="' + t[0] + '"' + (type === t[0] ? ' checked' : '') + '> ' + t[1] + '</label>';
    }).join('') + '</div><input class="form-control form-control-sm" id="fSearch" placeholder="Filter…">';
    Object.keys(lists).forEach(function (k) {
        out += '<div class="st-list" data-list="' + k + '"' + (type === k ? '' : ' hidden') + '>' + (lists[k].length ? lists[k].map(function (r) {
            return '<label><input type="checkbox" class="form-check-input" value="' + esc(r[0]) + '"' + (chosen[k + '|' + r[0]] ? ' checked' : '') + '> ' + esc(r[1]) + ' <span class="st-sub">' + esc(r[2]) + '</span></label>';
        }).join('') : '<div class="st-empty">' + (k === 'tag' ? 'No device has a tag yet.' : 'Nothing to choose.') + '</div>') + '</div>';
    });
    return out + '<div id="fMatch" class="st-sub"></div>';
}
function pickedTargets() {
    var type = $('[name=ttype]:checked').value;
    if (type === 'all') return [{ type: 'all' }];
    return $$('[data-list="' + type + '"] input:checked').map(function (c) { return { type: type, id: c.value }; });
}

function readSpec() {
    var mode = $('[name=mode]:checked').value;
    var secs = function (id) { var v = $(id).value; return v ? Math.floor(new Date(v).getTime() / 1000) : null; };
    return {
        mode: mode, startAt: secs('#fStart'), endAt: mode === 'once' ? null : secs('#fEnd'), every: $('#fEvery').value,
        times: $('#fTimes').value.split(/[,;\s]+/).filter(Boolean), days: $$('[name=day]:checked').map(function (d) { return Number(d.value); }),
        everyWeeks: Number($('#fWeeks').value), tz: Intl.DateTimeFormat().resolvedOptions().timeZone
    };
}

var previewTimer = null;
function preview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(function () {
        if (!editing || !$('#fMatch')) return;
        var targets = pickedTargets(), form = $('#fScript');
        var spec = $('[name=mode]') ? readSpec() : null;
        var showNext = function (text) { var e = $('#fNext'); if (e) e.textContent = text; };
        if (!targets.length) { $('#fMatch').textContent = 'Nothing selected.'; showNext(''); return; }
        call('preview', { scriptId: form ? form.value : sel, targets: targets, spec: spec }).then(function (p) {
            if (!editing || !$('#fMatch')) return;
            $('#fMatch').textContent = 'Matches ' + p.matched + ' device(s) now' + (p.runnable < p.matched ? '; the script can run on ' + p.runnable + ' of them' : '') + '.';
            showNext(p.error || (p.next.length ? 'Next runs: ' + p.next.map(function (t) { return new Date(t * 1000).toLocaleString(); }).join(' · ') : ''));
        }).catch(failed);
    }, 200);
}

function runOnForm() {
    var s = item(sel);
    editorPage('Run "' + s.name + '" now', pickerHtml([]), 'Run now', function () {
        var targets = pickedTargets();
        if (!targets.length) return Promise.reject(new Error('Choose at least one device, group or tag.'));
        return call('run', { scriptId: s._id, targets: targets }).then(function (r) {
            editing = false; tab = 'history'; historyOf = 'script';
            return done(queuedText(r))();
        });
    });
    preview();
}

function localInput(t) { if (!t) return ''; var d = new Date(t * 1000 - new Date(t * 1000).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); }

function scheduleForm(s) {
    var spec = s ? s.spec : { mode: 'interval', every: 21600, startAt: Math.floor(Date.now() / 1000), times: ['06:00'], days: [0, 1, 2, 3, 4, 5, 6] };
    var targets = s ? s.targets : (nodeId ? [{ type: 'node', id: nodeId }] : []);
    var modes = [['once', 'Once'], ['interval', 'Every…'], ['calendar', 'At set times'], ['perdevice', 'Once per device']];
    editorPage(s ? 'Edit schedule' : 'New schedule',
        field('Script', '<select class="form-select form-select-sm" id="fScript">' + options(scripts().map(function (x) { return [x._id, x.path + '/' + x.name]; }), s ? s.scriptId : sel) + '</select>') +
        field('Run on', pickerHtml(targets) + '<div class="st-sub">Groups and tags are re-checked at every run, so devices added later are included.</div>') +
        field('When', '<div class="st-row">' + modes.map(function (m) { return '<label class="st-check"><input type="radio" class="form-check-input" name="mode" value="' + m[0] + '"' + (spec.mode === m[0] ? ' checked' : '') + '> ' + m[1] + '</label>'; }).join('') + '</div>' +
            '<div data-mode="interval"><input class="form-control form-control-sm st-short" id="fEvery" value="' + esc(shortDuration(spec.every || 21600)) + '"> <span class="st-sub">for example 30m, 6h, 12hr, 1d 12h</span><div class="st-row st-presets">' +
            ['15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '7d'].map(function (p) { return btn('preset', p, '', 'data-id="' + p + '"'); }).join('') + '</div></div>' +
            '<div data-mode="calendar"><input class="form-control form-control-sm" id="fTimes" value="' + esc((spec.times || ['06:00']).join(', ')) + '" placeholder="06:00, 18:00"><div class="st-row">' +
            ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(function (d, i) { return '<label class="st-check"><input type="checkbox" class="form-check-input" name="day" value="' + i + '"' + ((spec.days || [0, 1, 2, 3, 4, 5, 6]).indexOf(i) >= 0 ? ' checked' : '') + '> ' + d + '</label>'; }).join('') +
            '</div>Every <input type="number" class="form-control form-control-sm st-tiny" id="fWeeks" min="1" max="52" value="' + (spec.everyWeeks || 1) + '"> week(s)</div>' +
            '<div data-mode="perdevice" class="st-sub">Each matching device runs it one time, including devices that join the group or get the tag later.</div>') +
        field('Start', '<input type="datetime-local" class="form-control form-control-sm st-date" id="fStart" value="' + localInput(spec.startAt) + '">') +
        '<div id="fEndRow">' + field('End (optional)', '<input type="datetime-local" class="form-control form-control-sm st-date" id="fEnd" value="' + localInput(spec.endAt) + '">') + '</div>' +
        '<div id="fNext" class="st-sub"></div>',
        'Save schedule', function () {
            var t = pickedTargets();
            if (!t.length) return Promise.reject(new Error('Choose at least one device, group or tag.'));
            return call('saveSchedule', { id: s ? s._id : null, scriptId: $('#fScript').value, targets: t, spec: readSpec() })
                .then(function () { editing = false; tab = 'schedules'; return done('Schedule saved.')(); });
        });
    showMode();
    preview();
}
function showMode() {
    var m = $('[name=mode]:checked'); if (!m) return;
    $$('[data-mode]').forEach(function (e) { e.hidden = e.getAttribute('data-mode') !== m.value; });
    $('#fEndRow').hidden = m.value === 'once';
}

/* ------------------------------------------------------------ variables */
function variableDialog(v) {
    var s = item(sel), scopes = [];
    var cur = v || { name: '', value: '', scope: nodeId ? 'node' : lib.canEdit ? 'global' : 'mesh', scopeTarget: null };
    var targets = [];
    if (lib.canEdit) {
        targets.push(['global|', 'Global']);
        scripts().forEach(function (x) { targets.push(['script|' + x._id, 'Script: ' + x.name]); });
    }
    lib.meshes.forEach(function (m) { targets.push(['mesh|' + m.id, 'Group: ' + m.name]); });
    lib.nodes.forEach(function (n) { targets.push(['node|' + n.id, 'Device: ' + n.name]); });
    var value = cur.scope + '|' + (cur.scopeTarget || (cur.scope === 'node' ? nodeId : ''));
    dialog(v ? 'Edit variable' : 'New variable',
        '<div>Name</div><input id="stvName" class="form-control" style="width:100%" value="' + esc(cur.name) + '">' +
        '<div>Value</div><input id="stvValue" class="form-control" style="width:100%" value="' + esc(cur.value) + '">' +
        '<div>Applies to</div><select id="stvScope" class="form-select" style="width:100%">' + options(targets, value) + '</select>',
        function (get) {
            var p = get('stvScope').split('|'), scope = p.shift();
            call('saveVariable', { id: v ? v._id : null, name: get('stvName'), value: get('stvValue'), scope: scope, scopeTarget: p.join('|') }).then(done('Variable saved.')).catch(failed);
        });
}

/* ------------------------------------------------------------ actions */
function folderOf(id) {
    var s = item(id);
    if (!s) return null;
    if (s.type === 'folder') return s._id;
    var f = lib.tree.find(function (i) { return i.type === 'folder' && i.path === s.path; });
    return f ? f._id : null;
}
function schedule(id) { return data.schedules.find(function (s) { return s._id === id; }); }

var actions = {
    tab: function (id) { tab = id; save('tab', id); notice(); render(); },
    back: function () { editing = false; refresh(); render(); },
    save: function () { notice(); var b = $('[data-act=save]'); b.disabled = true; editorPage.save().catch(function (e) { b.disabled = false; failed(e); }); },
    preset: function (p) { $('#fEvery').value = p; preview(); },
    runHere: function () { call('run', { scriptId: sel, targets: [{ type: 'node', id: nodeId }] }).then(function (r) { tab = 'history'; historyOf = 'node'; return done(queuedText(r))(); }).catch(failed); },
    runOn: function () { notice(); runOnForm(); },
    schedule: function () { notice(); scheduleForm(null); },
    editSchedule: function (id) { notice(); scheduleForm(schedule(id)); },
    pause: function (id) { call('setScheduleEnabled', { id: id, enabled: false }).then(done('Schedule paused.')).catch(failed); },
    resume: function (id) { call('setScheduleEnabled', { id: id, enabled: true }).then(done('Schedule resumed.')).catch(failed); },
    runSchedule: function (id) { call('runSchedule', { id: id }).then(done(queuedText)).catch(failed); },
    deleteSchedule: function (id) { confirmDialog('Delete schedule', 'Delete this schedule and its pending jobs?', function () { call('deleteSchedule', { id: id }).then(done('Schedule deleted.')).catch(failed); }); },
    newScript: function () { notice(); scriptEditor({ name: '', filetype: 'bash', content: '', folderId: folderOf(sel) }); },
    newBundle: function () { notice(); bundleEditor({ name: '', folderId: folderOf(sel) }); },
    edit: function () { notice(); call('getScript', { id: sel }).then(function (s) { s.id = s._id; (s.filetype === 'multi' ? bundleEditor : scriptEditor)(s); }).catch(failed); },
    newFolder: function () { promptDialog('New folder', 'Folder name', '', function (n) { call('newFolder', { name: n, folderId: folderOf(sel) }).then(done('Folder created.')).catch(failed); }); },
    rename: function () { var s = item(sel); promptDialog('Rename', 'New name', s.name, function (n) { call('rename', { id: s._id, name: n }).then(done('Renamed.')).catch(failed); }); },
    'delete': function () {
        var s = item(sel);
        confirmDialog('Delete ' + s.name, s.type === 'folder' ? 'Delete this folder, everything in it, and the related schedules?' : 'Delete this script and its schedules?', function () {
            call('deleteItem', { id: s._id }).then(done('Deleted.')).catch(failed);
        });
    },
    download: function () { window.location = 'pluginadmin.ashx?pin=scripttask&user=1&dl=' + encodeURIComponent(sel); },
    cancelJob: function (id) { call('cancelJob', { id: id }).then(done('Job cancelled.')).catch(failed); },
    expand: function (id) { expanded[id] = !expanded[id]; render(); },
    newVar: function () { variableDialog(null); },
    editVar: function (id) { variableDialog(data.variables.find(function (v) { return v._id === id; })); },
    deleteVar: function (id) { confirmDialog('Delete variable', 'Delete this variable?', function () { call('deleteVariable', { id: id }).then(done('Variable deleted.')).catch(failed); }); }
};

root.addEventListener('click', function (e) {
    var a = e.target.closest('[data-act]');
    if (a) { e.preventDefault(); if (!a.disabled) actions[a.getAttribute('data-act')](a.getAttribute('data-id')); return; }
    var row = e.target.closest('.st-item');
    if (!row) return;
    var id = row.getAttribute('data-id');
    if (item(id).type === 'folder' && (e.target.classList.contains('st-arrow') || sel === id)) { collapsed[id] = !collapsed[id]; save('collapsed', collapsed); }
    sel = id; save('sel', id); notice(); render();
    if (historyOf === 'script') refresh();
});
root.addEventListener('dblclick', function (e) {
    var row = e.target.closest('.st-item');
    if (row && item(row.getAttribute('data-id')).type === 'script') actions.edit();
});
root.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'stOnlyNode') { onlyNode = t.checked; save('onlyNode', onlyNode); render(); }
    else if (t.id === 'stHistoryOf') { historyOf = t.value; refresh().catch(failed); }
    else if (t.id === 'stFiles') upload(t.files);
    else if (editing) {
        if (t.name === 'ttype') $$('[data-list]').forEach(function (l) { l.hidden = l.getAttribute('data-list') !== t.value; });
        if (t.name === 'mode') showMode();
        preview();
    }
});
root.addEventListener('input', function (e) {
    if (e.target.id === 'fSearch') {
        var q = e.target.value.toLowerCase();
        $$('.st-list label').forEach(function (l) { l.hidden = l.textContent.toLowerCase().indexOf(q) < 0; });
    } else if (editing && /^(fEvery|fTimes|fWeeks|fStart|fEnd)$/.test(e.target.id)) preview();
});

/* upload by button or by dropping files; drag items onto folders to move them */
function upload(files) {
    if (!lib.canEdit) return;
    var folderId = folderOf(sel);
    Promise.all([].map.call(files, function (f) {
        return f.text().then(function (content) {
            var ext = f.name.split('.').pop().toLowerCase();
            var type = content.indexOf('#!') === 0 || ext === 'sh' ? 'bash' : ext;
            return call('saveScript', { folderId: folderId, name: f.name, filetype: type, content: content });
        });
    })).then(done('Uploaded ' + files.length + ' file(s).')).catch(function (e) { refresh().then(function () { failed(e); }); });
}
var dragged = null;
root.addEventListener('dragstart', function (e) {
    var row = e.target.closest && e.target.closest('.st-item');
    if (row) { dragged = row.getAttribute('data-id'); e.dataTransfer.setData('text/plain', dragged); }
});
root.addEventListener('dragend', function () { dragged = null; });
doc.addEventListener('dragover', function (e) { e.preventDefault(); });
doc.addEventListener('drop', function (e) {
    e.preventDefault();
    if (dragged) {
        var row = e.target.closest && e.target.closest('.st-folder');
        if (row && lib.canEdit && row.getAttribute('data-id') !== dragged) call('move', { id: dragged, folderId: row.getAttribute('data-id') }).then(done('Moved.')).catch(failed);
        dragged = null;
    } else if (e.dataTransfer.files.length && !editing) upload(e.dataTransfer.files);
});

refresh().catch(function (e) { root.innerHTML = '<div class="alert alert-danger st-bad">' + esc(e.message) + '</div>'; });
}());
