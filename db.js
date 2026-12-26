/**
 * Storage for ScriptTask: MongoDB when MeshCentral uses it, otherwise a NeDB file.
 * Keeps the collection / file name of ScriptTask 0.0.x so existing data carries over.
 * Returned documents always have string _id values.
 */
"use strict";

module.exports.CreateDB = function (meshserver) {
    const path = require('path');
    module.paths.push(path.join(meshserver.parentpath, 'node_modules'), path.join(meshserver.parentpath, '..'));

    let toId = id => id;
    const out = d => {
        d._id = String(d._id);
        if (d.jobSchedule != null) d.jobSchedule = String(d.jobSchedule);
        return d;
    };
    const q = query => (query._id != null) ? Object.assign({}, query, { _id: toId(query._id) }) : query;
    let backend;

    if (meshserver.args.mongodb) {
        const mongo = require('mongodb');
        const ObjectId = mongo.ObjectId || mongo.ObjectID;
        toId = id => ObjectId.isValid(id) ? new ObjectId(String(id)) : id;
        backend = mongo.MongoClient.connect(meshserver.args.mongodb).then(client => {
            const c = client.db(meshserver.args.mongodbname || 'meshcentral').collection('plugin_scripttask');
            ['name', 'path', 'queueTime', 'node', 'scriptId', 'type'].forEach(f => c.createIndex({ [f]: 1 }).catch(() => { }));
            return {
                find: (query, sort, limit) => { let r = c.find(query); if (sort) r = r.sort(sort); if (limit) r = r.limit(limit); return r.toArray(); },
                insert: doc => c.insertOne(doc).then(r => String(r.insertedId)),
                update: (query, set) => c.updateMany(query, { $set: set }),
                remove: query => c.deleteMany(query),
                close: () => client.close()
            };
        });
    } else {
        let Datastore = null;
        for (const name of ['@seald-io/nedb', '@yetzt/nedb', 'nedb']) {
            try { Datastore = require(name); break; } catch (e) { }
        }
        if (!Datastore) throw new Error('ScriptTask: no NeDB module found');
        const store = new Datastore({ filename: meshserver.getConfigFilePath('plugin-scripttask.db'), autoload: true });
        (store.setAutocompactionInterval || store.persistence.setAutocompactionInterval.bind(store.persistence)).call(store, 40000);
        const run = fn => new Promise((resolve, reject) => fn((err, res) => err ? reject(err) : resolve(res)));
        backend = Promise.resolve({
            find: (query, sort, limit) => run(cb => { let r = store.find(query); if (sort) r = r.sort(sort); if (limit) r = r.limit(limit); r.exec(cb); }),
            insert: doc => run(cb => store.insert(doc, cb)).then(d => d._id),
            update: (query, set) => run(cb => store.update(query, { $set: set }, { multi: true }, cb)),
            remove: query => run(cb => store.remove(query, { multi: true }, cb)),
            close: () => (store.stopAutocompaction || store.persistence.stopAutocompaction).call(store.stopAutocompaction ? store : store.persistence)
        });
    }

    return {
        close: () => backend.then(b => b.close()).catch(() => { }),
        find: (query, sort, limit) => backend.then(b => b.find(q(query), sort, limit)).then(docs => docs.map(out)),
        get: id => (typeof id !== 'string' || !id) ? Promise.resolve(null)
            : backend.then(b => b.find(q({ _id: id }))).then(d => d.length ? out(d[0]) : null),
        insert: doc => backend.then(b => b.insert(Object.assign({}, doc))),
        update: (id, set) => backend.then(b => b.update(q({ _id: id }), set)),
        remove: id => backend.then(b => b.remove(q({ _id: id }))),
        removeWhere: query => backend.then(b => b.remove(query))
    };
};
