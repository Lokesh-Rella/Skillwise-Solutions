const express = require('express');
const Database = require('better-sqlite3');
const cors = require('cors');
const { body, validationResult } = require('express-validator');
const multer = require('multer');
const csv = require('csv-parser');
const fs = require('fs');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const upload = multer({ dest: 'uploads/' });

// --- Database Setup ---
const db = new Database('./inventory.db');

// Product Table
db.prepare(`
CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    unit TEXT,
    category TEXT,
    brand TEXT,
    stock INTEGER NOT NULL,
    status TEXT
)
`).run();

// Inventory History
db.prepare(`
CREATE TABLE IF NOT EXISTS inventory_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER,
    old_quantity INTEGER,
    new_quantity INTEGER,
    change_date TEXT,
    user_info TEXT
)
`).run();

// Insert sample data on first run
const count = db.prepare(`SELECT COUNT(*) AS total FROM products`).get().total;
if (count === 0) {
    const insert = db.prepare(`
        INSERT INTO products (name, unit, category, brand, stock, status)
        VALUES (?, ?, ?, ?, ?, ?)
    `);

    insert.run("Laptop Pro X", "pcs", "Electronics", "TechCorp", 50, "In Stock");
    insert.run("Office Chair Max", "pcs", "Furniture", "ErgoHome", 0, "Out of Stock");
    insert.run("Wireless Mouse", "pcs", "Electronics", "GadgetCo", 120, "In Stock");
}


// ---------------------- API ROUTES ----------------------

// GET All products
app.get('/api/products', (req, res) => {
    const searchName = req.query.name || '';
    const category = req.query.category || '';

    let sql = `SELECT * FROM products WHERE 1=1`;
    const params = [];

    if (searchName) {
        sql += ` AND name LIKE ?`;
        params.push(`%${searchName}%`);
    }
    if (category) {
        sql += ` AND category = ?`;
        params.push(category);
    }

    const rows = db.prepare(sql).all(...params);
    res.json(rows);
});


// Add New Product
app.post('/api/products', [
    body('name').notEmpty(),
    body('stock').isInt({ min: 0 })
], (req, res) => {

    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { name, unit, category, brand, stock } = req.body;
    const status = stock > 0 ? 'In Stock' : 'Out of Stock';

    try {
        const stmt = db.prepare(`
            INSERT INTO products (name, unit, category, brand, stock, status)
            VALUES (?, ?, ?, ?, ?, ?)
        `);

        const result = stmt.run(name, unit, category, brand, stock, status);
        const newProduct = db.prepare(`SELECT * FROM products WHERE id = ?`).get(result.lastInsertRowid);

        res.status(201).json(newProduct);

    } catch (e) {
        if (e.message.includes('UNIQUE')) {
            return res.status(400).json({ message: 'Product name must be unique' });
        }
        res.status(500).json({ error: e.message });
    }
});


// Update Product + History
app.put('/api/products/:id', [
    body('name').notEmpty(),
    body('stock').isInt({ min: 0 })
], (req, res) => {

    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { id } = req.params;
    const { name, unit, category, brand, stock } = req.body;

    const existing = db.prepare(`SELECT stock FROM products WHERE id = ?`).get(id);
    if (!existing) return res.status(404).json({ message: 'Product not found' });

    const oldStock = existing.stock;
    const status = stock == 0 ? 'Out of Stock' : 'In Stock';

    try {
        db.prepare(`
            UPDATE products
            SET name = ?, unit = ?, category = ?, brand = ?, stock = ?, status = ?
            WHERE id = ?
        `).run(name, unit, category, brand, stock, status, id);

        if (oldStock !== stock) {
            db.prepare(`
                INSERT INTO inventory_history (product_id, old_quantity, new_quantity, change_date, user_info)
                VALUES (?, ?, ?, ?, ?)
            `).run(id, oldStock, stock, new Date().toISOString(), 'Admin/API');
        }

        const updatedProduct = db.prepare(`SELECT * FROM products WHERE id = ?`).get(id);
        res.json(updatedProduct);

    } catch (e) {
        if (e.message.includes('UNIQUE')) {
            return res.status(400).json({ message: 'Product name must be unique' });
        }
        res.status(500).json({ error: e.message });
    }
});


// Delete Product
app.delete('/api/products/:id', (req, res) => {

    const result = db.prepare(`DELETE FROM products WHERE id = ?`).run(req.params.id);

    if (result.changes === 0) return res.status(404).json({ message: 'Product not found' });

    res.status(204).send();
});


// Get Product History
app.get('/api/products/:id/history', (req, res) => {

    const logs = db.prepare(`
        SELECT * FROM inventory_history
        WHERE product_id = ?
        ORDER BY change_date DESC
    `).all(req.params.id);

    res.json(logs);
});


// CSV Import
app.post('/api/products/import', upload.single('csvFile'), (req, res) => {

    if (!req.file) return res.status(400).json({ message: 'No file uploaded.' });

    const filePath = req.file.path;
    const rows = [];

    fs.createReadStream(filePath)
        .pipe(csv())
        .on('data', data => rows.push(data))
        .on('end', () => {

            let added = 0, skipped = 0;

            const insert = db.prepare(`
                INSERT INTO products (name, unit, category, brand, stock, status)
                VALUES (?, ?, ?, ?, ?, ?)
            `);

            rows.forEach(row => {
                const { name, unit, category, brand, stock } = row;
                if (!name || stock === undefined) return skipped++;

                const exists = db.prepare(`SELECT id FROM products WHERE name = ? COLLATE NOCASE`).get(name);
                if (exists) return skipped++;

                const status = stock > 0 ? 'In Stock' : 'Out of Stock';

                try {
                    insert.run(name, unit, category, brand, Number(stock), status);
                    added++;
                } catch {
                    skipped++;
                }
            });

            fs.unlinkSync(filePath);
            res.json({ message: "CSV import completed", added, skipped });
        });
});


// CSV Export
app.get('/api/products/export', (req, res) => {

    const products = db.prepare(`
        SELECT name, unit, category, brand, stock, status FROM products
    `).all();

    if (products.length === 0) return res.status(404).json({ message: "No products to export" });

    const fields = ["name", "unit", "category", "brand", "stock", "status"];
    let csvContent = fields.join(",") + "\n";

    products.forEach(p => {
        csvContent += fields.map(f => p[f] ?? "").join(",") + "\n";
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="products_export.csv"');
    res.send(csvContent);
});


// Start Server
app.listen(PORT, () =>
    console.log(`Server running on http://localhost:${PORT}`)
);
