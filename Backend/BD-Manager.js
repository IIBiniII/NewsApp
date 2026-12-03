const sqlite3 = require('sqlite3').verbose();

class Database {
    constructor(dbPath) {
        // La connexion est ouverte une seule fois à l'instanciation de la classe
        this.db = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => {
            if (err) {
                console.error('Erreur de connexion :', err.message);
            } else {
                console.log('Connecté à la base de données SQLite.');
            }
        });
    }

    all(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.all(sql, params, (err, rows) => {
                if (err) reject(err);
                else resolve(rows);
            });
        });
    }

    get(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.get(sql, params, (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });
    }

    run(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.db.run(sql, params, function (err) {
                if (err) reject(err);
                else resolve({ id: this.lastID, changes: this.changes });
            });
        });
    }

    prepare(sql) {
        const stmt = this.db.prepare(sql);
        
        return {
            run: (params = []) => {
                return new Promise((resolve, reject) => {
                    stmt.run(params, function (err) {
                        if (err) reject(err);
                        else resolve({ id: this.lastID, changes: this.changes });
                    });
                });
            },
            get: (params = []) => {
                return new Promise((resolve, reject) => {
                    stmt.get(params, (err, row) => {
                        if (err) reject(err);
                        else resolve(row);
                    });
                });
            },
            finalize: () => {
                return new Promise((resolve, reject) => {
                    stmt.finalize((err) => {
                        if (err) reject(err);
                        else resolve();
                    });
                });
            }
        };
    }


    close() {
        return new Promise((resolve, reject) => {
            this.db.close((err) => {
                if (err) reject(err);
                else {
                    console.log('Fermeture de la base de données.');
                    resolve();
                }
            });
        });
    }
}

module.exports = new Database('./my-database.db');
