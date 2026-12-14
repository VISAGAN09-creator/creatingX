const SIZES = Object.freeze(['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL']);
const NAME_MAX = 80;
const SAVE_LIMIT = 400;

function cleanName(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function nameKey(value) {
  return cleanName(value).normalize('NFKC').toLocaleLowerCase('en-US');
}

function quantities(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const size of SIZES) {
    const count = value[size];
    if (!Number.isSafeInteger(count) || count < 0) return null;
    result[size] = count;
  }
  if (totalOf(result) > Number.MAX_SAFE_INTEGER) return null;
  return result;
}

function totalOf(value) {
  return SIZES.reduce((total, size) => total + (Number.isSafeInteger(value[size]) && value[size] > 0 ? value[size] : 0), 0);
}

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function asyncRoute(handler) {
  return (req, res) => Promise.resolve(handler(req, res)).catch((error) => {
    res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Inventory-Stocks request failed.' });
  });
}

function registerInventoryStocksRoutes(app, { getDatabase, serverTimestamp, documentIdField }) {
  const database = () => {
    const db = getDatabase();
    if (!db) fail(503, 'Inventory-Stocks database is unavailable.');
    return db;
  };
  const orderRef = (db) => db.collection('_inventoryStocksMeta').doc('order');
  const currentOrderVersion = (snapshot) => snapshot.exists ? snapshot.data().version || 0 : 0;

  app.get('/api/admin/inventory-stocks', asyncRoute(async (_req, res) => {
    const db = database();
    const [typeSnapshot, orderSnapshot] = await Promise.all([
      db.collection('inventoryStocks').orderBy('sortOrder').get(),
      orderRef(db).get(),
    ]);
    const results = await Promise.all(typeSnapshot.docs.map(async (doc) => {
      const colors = await doc.ref.collection('colors').get();
      const total = colors.docs.reduce((sum, color) => sum + totalOf(color.data().quantities || {}), 0);
      return { id: doc.id, ...doc.data(), totalStock: total };
    }));
    res.json({ success: true, types: results, orderVersion: currentOrderVersion(orderSnapshot) });
  }));

  app.post('/api/admin/inventory-stocks', asyncRoute(async (req, res) => {
    const db = database();
    const name = cleanName(req.body?.name);
    if (!name) fail(400, 'Enter a T-shirt type name.');
    if (name.length > NAME_MAX) fail(400, `Type names must be ${NAME_MAX} characters or fewer.`);
    const key = nameKey(name);
    const ref = db.collection('inventoryStocks').doc();
    const meta = orderRef(db);
    let orderVersion;
    await db.runTransaction(async (tx) => {
      const collection = db.collection('inventoryStocks');
      const [order, existing, allTypes] = await Promise.all([tx.get(meta), tx.get(collection.where('nameKey', '==', key)), tx.get(collection.orderBy('sortOrder'))]);
      if (!existing.empty) fail(409, 'A T-shirt type with this name already exists.');
      const version = currentOrderVersion(order);
      orderVersion = version + 1;
      tx.create(ref, { name, nameKey: key, sortOrder: allTypes.size, version: 1, deleting: false, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      tx.set(meta, { version: orderVersion, updatedAt: serverTimestamp() }, { merge: true });
    });
    res.status(201).json({ success: true, type: { id: ref.id, name, version: 1 }, orderVersion });
  }));

  app.patch('/api/admin/inventory-stocks/:typeId', asyncRoute(async (req, res) => {
    const db = database();
    const ref = db.collection('inventoryStocks').doc(req.params.typeId);
    const name = cleanName(req.body?.name);
    if (!name) fail(400, 'Enter a T-shirt type name.');
    if (name.length > NAME_MAX) fail(400, `Type names must be ${NAME_MAX} characters or fewer.`);
    const key = nameKey(name);
    let version;
    let orderVersion;
    if (!Number.isSafeInteger(req.body?.version)) fail(400, 'Refresh the type before renaming it.');
    await db.runTransaction(async (tx) => {
      const meta = orderRef(db);
      const [type, order, existing] = await Promise.all([tx.get(ref), tx.get(meta), tx.get(db.collection('inventoryStocks').where('nameKey', '==', key))]);
      if (!type.exists || type.data().deleting) fail(404, 'T-shirt type not found.');
      if ((type.data().version || 0) !== req.body.version) fail(409, 'This type changed elsewhere. Refresh before renaming.');
      if (existing.docs.some((doc) => doc.id !== ref.id)) fail(409, 'A T-shirt type with this name already exists.');
      version = (type.data().version || 0) + 1;
      tx.update(ref, { name, nameKey: key, version, updatedAt: serverTimestamp() });
      orderVersion = currentOrderVersion(order) + 1;
      tx.set(meta, { version: orderVersion, updatedAt: serverTimestamp() }, { merge: true });
    });
    res.json({ success: true, version, orderVersion });
  }));

  app.put('/api/admin/inventory-stocks/order', asyncRoute(async (req, res) => {
    const db = database();
    const ids = req.body?.typeIds;
    const expected = req.body?.orderVersion;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length || !Number.isSafeInteger(expected)) {
      fail(400, 'Provide the current order version and a unique ordered list of type IDs.');
    }
    let orderVersion;
    await db.runTransaction(async (tx) => {
      const meta = orderRef(db);
      const [order, snapshot] = await Promise.all([tx.get(meta), tx.get(db.collection('inventoryStocks').orderBy('sortOrder'))]);
      const version = currentOrderVersion(order);
      if (version !== expected) fail(409, 'The type order changed elsewhere. Refresh and try again.');
      const docs = snapshot.docs;
      const currentIds = docs.map((doc) => doc.id);
      if (docs.some((doc) => doc.data().deleting) || ids.length !== currentIds.length || ids.some((id) => !currentIds.includes(id))) {
        fail(409, 'The type list changed elsewhere. Refresh before reordering.');
      }
      ids.forEach((id, index) => tx.update(db.collection('inventoryStocks').doc(id), { sortOrder: index, updatedAt: serverTimestamp() }));
      orderVersion = version + 1;
      tx.set(meta, { version: orderVersion, updatedAt: serverTimestamp() }, { merge: true });
    });
    res.json({ success: true, orderVersion });
  }));

  app.get('/api/admin/inventory-stocks/:typeId/colors', asyncRoute(async (req, res) => {
    const db = database();
    const type = await db.collection('inventoryStocks').doc(req.params.typeId).get();
    if (!type.exists || type.data().deleting) fail(404, 'T-shirt type not found.');
    const colors = await type.ref.collection('colors').orderBy('nameKey').get();
    res.json({ success: true, type: { id: type.id, ...type.data() }, colors: colors.docs.map((doc) => ({ id: doc.id, ...doc.data() })) });
  }));

  app.put('/api/admin/inventory-stocks/:typeId/colors', asyncRoute(async (req, res) => {
    const db = database();
    const typeRef = db.collection('inventoryStocks').doc(req.params.typeId);
    const colorsRef = typeRef.collection('colors');
    const changes = req.body?.changes;
    if (!Array.isArray(changes) || !changes.length || changes.length > SAVE_LIMIT) fail(400, `Save between 1 and ${SAVE_LIMIT} color changes at a time.`);

    const prepared = changes.map((change) => {
      const name = cleanName(change?.name);
      const stock = quantities(change?.quantities);
      if (!name) fail(400, 'Every color needs a name.');
      if (name.length > NAME_MAX) fail(400, `Color names must be ${NAME_MAX} characters or fewer.`);
      if (!stock) fail(400, 'Every size quantity must be a non-negative whole number.');
      if (change.id !== undefined && (typeof change.id !== 'string' || !Number.isSafeInteger(change.version))) fail(400, 'Refresh the inventory before saving color changes.');
      return { id: change.id || colorsRef.doc().id, name, nameKey: nameKey(name), quantities: stock, expectedVersion: change.version };
    });
    if (new Set(prepared.map((entry) => entry.id)).size !== prepared.length) fail(400, 'A color can only be included once per save.');

    let saved;
    await db.runTransaction(async (tx) => {
      const [type, colorSnapshot] = await Promise.all([tx.get(typeRef), tx.get(colorsRef)]);
      if (!type.exists || type.data().deleting) fail(404, 'T-shirt type not found.');
      const existing = new Map(colorSnapshot.docs.map((doc) => [doc.id, { ref: doc.ref, data: doc.data() }]));
      const changed = new Map(prepared.map((entry) => [entry.id, entry]));
      const finalNames = new Set();
      for (const [id, record] of existing) {
        const next = changed.get(id);
        const key = next ? next.nameKey : record.data.nameKey || nameKey(record.data.name);
        if (finalNames.has(key)) fail(409, 'Color names must be unique within a T-shirt type.');
        finalNames.add(key);
        if (next && (record.data.version || 0) !== next.expectedVersion) fail(409, 'A color changed elsewhere. Refresh before saving.');
      }
      for (const entry of prepared) {
        if (!existing.has(entry.id)) {
          if (finalNames.has(entry.nameKey)) fail(409, 'Color names must be unique within a T-shirt type.');
          finalNames.add(entry.nameKey);
        }
      }
      const nextTypeVersion = (type.data().colorVersion || 0) + 1;
      tx.update(typeRef, { colorVersion: nextTypeVersion, updatedAt: serverTimestamp() });
      for (const entry of prepared) {
        const ref = colorsRef.doc(entry.id);
        const old = existing.get(entry.id);
        const version = old ? (old.data.version || 0) + 1 : 1;
        const fields = { name: entry.name, nameKey: entry.nameKey, quantities: entry.quantities, version, updatedAt: serverTimestamp() };
        if (old) tx.update(ref, fields);
        else tx.create(ref, { ...fields, createdAt: serverTimestamp() });
      }
      saved = prepared.map((entry) => ({ id: entry.id, name: entry.name, nameKey: entry.nameKey, quantities: entry.quantities }));
    });
    const colors = await colorsRef.orderBy('nameKey').get();
    res.json({ success: true, colors: colors.docs.map((doc) => ({ id: doc.id, ...doc.data() })), updated: saved });
  }));

  app.delete('/api/admin/inventory-stocks/:typeId/colors/:colorId', asyncRoute(async (req, res) => {
    const db = database();
    const typeRef = db.collection('inventoryStocks').doc(req.params.typeId);
    const colorRef = typeRef.collection('colors').doc(req.params.colorId);
    await db.runTransaction(async (tx) => {
      const [type, color] = await Promise.all([tx.get(typeRef), tx.get(colorRef)]);
      if (!type.exists || type.data().deleting || !color.exists) fail(404, 'Color not found.');
      if (color.data().version !== req.body?.version) fail(409, 'This color changed elsewhere. Refresh before deleting.');
      tx.delete(colorRef);
      tx.update(typeRef, { colorVersion: (type.data().colorVersion || 0) + 1, updatedAt: serverTimestamp() });
    });
    res.json({ success: true });
  }));

  app.delete('/api/admin/inventory-stocks/:typeId', asyncRoute(async (req, res) => {
    const db = database();
    const ref = db.collection('inventoryStocks').doc(req.params.typeId);
    const deleting = await db.runTransaction(async (tx) => {
      const type = await tx.get(ref);
      if (!type.exists) return false;
      if (!type.data().deleting && type.data().version !== req.body?.version) fail(409, 'This type changed elsewhere. Refresh before deleting.');
      if (!type.data().deleting) tx.update(ref, { deleting: true, version: (type.data().version || 0) + 1, updatedAt: serverTimestamp() });
      return true;
    });
    if (!deleting) fail(404, 'T-shirt type not found.');

    // Keep the parent marked as deleting until every child is removed. If a
    // batch fails, retrying this confirmed delete safely finishes the cleanup.
    const colors = ref.collection('colors');
    for (;;) {
      const page = await colors.orderBy(documentIdField).limit(400).get();
      if (page.empty) break;
      const batch = db.batch();
      page.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
    await db.runTransaction(async (tx) => {
      const meta = orderRef(db);
      const [type, order, snapshot] = await Promise.all([tx.get(ref), tx.get(meta), tx.get(db.collection('inventoryStocks').orderBy('sortOrder'))]);
      if (!type.exists) return;
      const remaining = snapshot.docs.filter((doc) => doc.id !== ref.id).sort((a, b) => a.data().sortOrder - b.data().sortOrder);
      remaining.forEach((doc, index) => tx.update(doc.ref, { sortOrder: index, updatedAt: serverTimestamp() }));
      tx.delete(ref);
      tx.set(meta, { version: currentOrderVersion(order) + 1, updatedAt: serverTimestamp() }, { merge: true });
    });
    res.json({ success: true });
  }));
}

module.exports = { SIZES, cleanName, nameKey, quantities, totalOf, registerInventoryStocksRoutes };
