const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const cors = require("cors");
const { body, validationResult } = require("express-validator");
const multer = require("multer");
const csv = require("csv-parser");
const fs = require("fs");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// File uploads
const upload = multer({ dest: "uploads/" });

// ------------------- Database Init -------------------
const db = new sqlite3.Database("./inventory.db");

// Create Products Table
db.run(`
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  unit TEXT,
  category TEXT,
  brand TEXT,
  stock INTEGER NOT NULL,
  status TEXT
)
`);

// Create Inventory History Table
db.run(`
CREATE TABLE IF NOT EXISTS inventory_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER,
  old_quantity INTEGER,
  new_quantity INTEGER,
  change_date TEXT,
  user_info TEXT
)
`);

// Insert sample data only once
db.get(`SELECT COUNT(*) AS total FROM products`, (err, row) => {
  if (row.total === 0) {
    const sql = `
      INSERT INTO products (name, unit, category, brand, stock, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `;
    db.run(sql, ["Laptop Pro X", "pcs", "Electronics", "TechCorp", 50, "In Stock"]);
    db.run(sql, ["Office Chair Max", "pcs", "Furniture", "ErgoHome", 0, "Out of Stock"]);
    db.run(sql, ["Wireless Mouse", "pcs", "Electronics", "GadgetCo", 120, "In Stock"]);
  }
});

// ------------------- ROUTES -------------------

// Get All Products
app.get("/api/products", (req, res) => {
  const name = req.query.name || "";
  const category = req.query.category || "";

  let sql = `SELECT * FROM products WHERE 1=1`;
  const params = [];

  if (name) {
    sql += ` AND name LIKE ?`;
    params.push(`%${name}%`);
  }

  if (category) {
    sql += ` AND category = ?`;
    params.push(category);
  }

  db.all(sql, params, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

// Add Product
app.post(
  "/api/products",
  [body("name").notEmpty(), body("stock").isInt({ min: 0 })],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { name, unit, category, brand, stock } = req.body;
    const status = stock > 0 ? "In Stock" : "Out of Stock";

    const sql = `
      INSERT INTO products (name, unit, category, brand, stock, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `;

    db.run(sql, [name, unit, category, brand, stock, status], function (err) {
      if (err) {
        if (err.message.includes("UNIQUE"))
          return res.status(400).json({ message: "Product name must be unique" });

        return res.status(500).json({ error: err.message });
      }

      db.get(`SELECT * FROM products WHERE id = ?`, [this.lastID], (err, row) => {
        res.status(201).json(row);
      });
    });
  }
);

// Update Product
app.put(
  "/api/products/:id",
  [body("name").notEmpty(), body("stock").isInt({ min: 0 })],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const { id } = req.params;
    const { name, unit, category, brand, stock } = req.body;

    db.get(`SELECT stock FROM products WHERE id = ?`, [id], (err, oldRow) => {
      if (!oldRow) return res.status(404).json({ message: "Product not found" });

      const status = stock > 0 ? "In Stock" : "Out of Stock";

      const sql = `
        UPDATE products
        SET name=?, unit=?, category=?, brand=?, stock=?, status=?
        WHERE id=?
      `;

      db.run(
        sql,
        [name, unit, category, brand, stock, status, id],
        function (err) {
          if (err) {
            if (err.message.includes("UNIQUE"))
              return res.status(400).json({ message: "Product name must be unique" });

            return res.status(500).json({ error: err.message });
          }

          // Insert history if changed
          if (oldRow.stock !== stock) {
            db.run(
              `
              INSERT INTO inventory_history
              (product_id, old_quantity, new_quantity, change_date, user_info)
              VALUES (?, ?, ?, ?, ?)
              `,
              [id, oldRow.stock, stock, new Date().toISOString(), "Admin/API"]
            );
          }

          db.get(`SELECT * FROM products WHERE id = ?`, [id], (err, row) => {
            res.json(row);
          });
        }
      );
    });
  }
);

// Delete Product
app.delete("/api/products/:id", (req, res) => {
  db.run(`DELETE FROM products WHERE id = ?`, [req.params.id], function (err) {
    if (this.changes === 0)
      return res.status(404).json({ message: "Product not found" });

    res.status(204).send();
  });
});

// Product History
app.get("/api/products/:id/history", (req, res) => {
  db.all(
    `
    SELECT * FROM inventory_history
    WHERE product_id = ?
    ORDER BY change_date DESC
    `,
    [req.params.id],
    (err, rows) => {
      res.json(rows);
    }
  );
});

// CSV Import
app.post("/api/products/import", upload.single("csvFile"), (req, res) => {
  if (!req.file) return res.status(400).json({ message: "No file uploaded." });

  const filePath = req.file.path;
  const rows = [];

  fs.createReadStream(filePath)
    .pipe(csv())
    .on("data", data => rows.push(data))
    .on("end", () => {
      let added = 0;
      let skipped = 0;

      rows.forEach(({ name, unit, category, brand, stock }) => {
        if (!name || stock === undefined) return skipped++;

        db.get(`SELECT id FROM products WHERE name = ?`, [name], (err, exists) => {
          if (exists) return skipped++;

          const status = Number(stock) > 0 ? "In Stock" : "Out of Stock";

          db.run(
            `
            INSERT INTO products (name, unit, category, brand, stock, status)
            VALUES (?, ?, ?, ?, ?, ?)
            `,
            [name, unit, category, brand, Number(stock), status],
            err => {
              if (err) skipped++;
              else added++;
            }
          );
        });
      });

      fs.unlinkSync(filePath);
      res.json({ message: "CSV import completed", added, skipped });
    });
});

// CSV Export
app.get("/api/products/export", (req, res) => {
  db.all(`SELECT name, unit, category, brand, stock, status FROM products`, (err, rows) => {
    if (rows.length === 0)
      return res.status(404).json({ message: "No products to export" });

    const fields = ["name", "unit", "category", "brand", "stock", "status"];
    let csvContent = fields.join(",") + "\n";

    rows.forEach(row => {
      csvContent += fields
        .map(field => (row[field] ?? "").toString().replace(/,/g, " "))
        .join(",") + "\n";
    });

    res.setHeader("Content-Type", "text/csv");
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="products_export.csv"'
    );
    res.send(csvContent);
  });
});

// Start Server
app.listen(PORT, () => {
  console.log(`Server running on ${PORT}`);
});
