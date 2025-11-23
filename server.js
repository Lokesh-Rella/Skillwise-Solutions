const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const { body, validationResult } = require('express-validator');
const multer = require('multer');
const csv = require('csv-parser');
const fs = require('fs');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// --- Middlewares ---
app.use(cors());
app.use(express.json());

// --- Multer Configuration for File Uploads ---
// Files will be stored in a temporary 'uploads/' directory
const upload = multer({ dest: 'uploads/' });

// --- Database Setup and Initialization ---
const db = new sqlite3.Database('./inventory.db', (err) => {
    if (err) {
        console.error('Error opening database ' + err.message);
    } else {
        console.log('Connected to the SQLite database.');

        db.serialize(() => {
            // 1. Products Table
            db.run(`CREATE TABLE IF NOT EXISTS products (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                unit TEXT,
                category TEXT,
                brand TEXT,
                stock INTEGER NOT NULL,
                status TEXT
            )`);

            // 2. Inventory History Table
            db.run(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    unit TEXT,
    category TEXT,
    brand TEXT,
    stock INTEGER NOT NULL,
    status TEXT
)`);

            // Insert initial dummy data
            db.get('SELECT COUNT(*) AS count FROM products', (err, row) => {
                if (row.count === 0) {
                    const stmt = db.prepare("INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
                    const products = [
                        [null, "Laptop Pro X", "pcs", "Electronics", "TechCorp", 50, "In Stock"],
                        [null, "Office Chair Max", "pcs", "Furniture", "ErgoHome", 0, "Out of Stock"],
                        [null, "Wireless Mouse", "pcs", "Electronics", "GadgetCo", 120, "In Stock"],
                    ];
                    products.forEach(p => stmt.run(p));
                    stmt.finalize();
                    console.log('Inserted initial product data.');
                }
            });
        });
    }
});

// --- API Endpoints ---

// GET /api/products - Get all products (or filtered by name/category)
app.get('/api/products', (req, res) => {
    const searchName = req.query.name || '';
    const category = req.query.category || '';

    let sql = `SELECT * FROM products WHERE 1=1`;
    const params = [];

    if (searchName) {
        sql += ` AND name LIKE ? COLLATE NOCASE`;
        params.push(`%${searchName}%`);
    }
    if (category) {
        sql += ` AND category = ?`;
        params.push(category);
    }

    db.all(sql, params, (err, rows) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        res.json(rows);
    });
});

// POST /api/products - Add a new product
app.post('/api/products', [
    body('name').notEmpty().withMessage('Name is required'),
    body('stock').isInt({ min: 0 }).withMessage('Stock must be a non-negative integer'),
], (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() });
    }

    const { name, unit, category, brand, stock } = req.body;
    const status = stock > 0 ? 'In Stock' : 'Out of Stock';

    const sql = `INSERT INTO products (name, unit, category, brand, stock, status) VALUES (?, ?, ?, ?, ?, ?)`;

    db.run(sql, [name, unit, category, brand, stock, status, image], function (err) {
        if (err) {
            if (err.message.includes('UNIQUE constraint failed')) {
                return res.status(400).json({ message: 'Product name must be unique' });
            }
            return res.status(500).json({ error: err.message });
        }

        db.get(`SELECT * FROM products WHERE id = ?`, [this.lastID], (err, product) => {
            res.status(201).json(product);
        });
    });
});


// PUT /api/products/:id - Update product (with history tracking)
app.put('/api/products/:id', [
    body('name').notEmpty().withMessage('Name is required'),
    body('stock').isInt({ min: 0 }).withMessage('Stock must be a non-negative integer'),
], async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() });
    }

    const { id } = req.params;
    const { name, unit, category, brand, stock } = req.body;
    const newStock = parseInt(stock);

    // 1. Fetch current stock for history tracking
    db.get('SELECT stock FROM products WHERE id = ?', [id], (err, product) => {
        if (err || !product) {
            return res.status(404).json({ message: 'Product not found' });
        }

        const oldStock = product.stock;

        // 2. Update the product
        const updateSql = `UPDATE products SET name = ?, unit = ?, category = ?, brand = ?, stock = ?, status = ? WHERE id = ?`;
        const status = newStock === 0 ? 'Out of Stock' : 'In Stock';

        db.run(updateSql, [name, unit, category, brand, newStock, status, image, id], function (updateErr) {
            if (updateErr) {
                if (updateErr.message.includes('UNIQUE constraint failed')) {
                    return res.status(400).json({ message: 'Product name must be unique' });
                }
                return res.status(500).json({ error: updateErr.message });
            }

            // 3. Inventory History Tracking (if stock changed)
            if (oldStock !== newStock) {
                const logSql = `INSERT INTO inventory_history (product_id, old_quantity, new_quantity, change_date, user_info) VALUES (?, ?, ?, ?, ?)`;
                db.run(logSql, [id, oldStock, newStock, new Date().toISOString(), 'Admin/API']);
            }

            // 4. Return the updated product data
            db.get('SELECT * FROM products WHERE id = ?', [id], (fetchErr, updatedProduct) => {
                res.json(updatedProduct);
            });
        });
    });
});


// DELETE /api/products/:id - Delete a product
app.delete('/api/products/:id', (req, res) => {
    const { id } = req.params;

    // Note: The ON DELETE CASCADE constraint on the history table should automatically delete related history logs.
    const deleteSql = 'DELETE FROM products WHERE id = ?';
    db.run(deleteSql, [id], function (err) {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        if (this.changes === 0) {
            return res.status(404).json({ message: 'Product not found' });
        }
        res.status(204).send();
    });
});

// GET /api/products/:id/history - Get inventory history
app.get('/api/products/:id/history', (req, res) => {
    const { id } = req.params;
    const sql = `SELECT * FROM inventory_history WHERE product_id = ? ORDER BY change_date DESC`;

    db.all(sql, [id], (err, rows) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }
        res.json(rows);
    });
});


// POST /api/products/import - Import CSV
app.post('/api/products/import', upload.single('csvFile'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: 'No file uploaded.' });
    }

    const filePath = req.file.path;
    const results = [];
    let addedCount = 0;
    let skippedCount = 0;

    fs.createReadStream(filePath)
        .pipe(csv())
        .on('data', (data) => results.push(data))
        .on('end', async () => {
            for (const row of results) {
                const { name, unit, category, brand, stock } = row;


                // Skip row if essential fields are missing
                if (!name || !stock) {
                    skippedCount++;
                    continue;
                }

                // Check for duplicate name (case-insensitive)
                const existingProduct = await new Promise((resolve, reject) => {
                    db.get('SELECT id FROM products WHERE name = ? COLLATE NOCASE', [name], (err, row) => {
                        if (err) reject(err);
                        resolve(row);
                    });
                });

                if (existingProduct) {
                    skippedCount++;
                } else {
                    const newStatus = parseInt(stock) > 0 ? 'In Stock' : 'Out of Stock';
                    const sql = `INSERT INTO products (name, unit, category, brand, stock, status) VALUES (?, ?, ?, ?, ?, ?)`;
                    try {
                        await new Promise((resolve, reject) => {
                            db.run(sql, [name, unit || null, category || null, brand || null, parseInt(stock) || 0, newStatus], (err) => {
                                if (err) reject(err);
                                resolve();
                            });
                        });
                        addedCount++;
                    } catch (e) {
                        console.error("Error inserting product during import:", e);
                        skippedCount++;
                    }
                }
            }

            // Cleanup the uploaded file
            fs.unlinkSync(filePath);

            res.json({
                message: 'CSV import complete.',
                added: addedCount,
                skipped: skippedCount
            });
        });
});


// GET /api/products/export - Export CSV
app.get('/api/products/export', (req, res) => {
    db.all('SELECT name, unit, category, brand, stock, status FROM products', (err, rows) => {
        if (err) {
            return res.status(500).json({ error: err.message });
        }

        if (rows.length === 0) {
            return res.status(404).json({ message: 'No products to export' });
        }

        // --- Manual CSV String Creation ---
        const headers = ['name', 'unit', 'category', 'brand', 'stock', 'status'];
        let csvContent = headers.join(',') + '\n';

        rows.forEach(row => {
            const values = headers.map(header => {
                let value = row[header];
                if (typeof value === 'string' && value.includes(',')) {
                    // Simple quoting for CSV fields containing commas
                    value = `"${value.replace(/"/g, '""')}"`;
                }
                return value;
            });
            csvContent += values.join(',') + '\n';
        });

        // --- Send response with headers for download ---
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="products_export.csv"');
        res.status(200).send(csvContent);
    });
});


// --- Server Start ---
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});