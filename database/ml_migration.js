const fs = require('fs');
const path = require('path');
const dbMod = require('./db');

function resolverArchivoSqlite() {
  const candidatos = [
    path.join(__dirname, '..', 'datey_multibarberia.sqlite'),
    path.join(__dirname, 'datey_multibarberia.sqlite'),
    path.join(process.cwd(), 'datey_multibarberia.sqlite'),
    path.join(process.cwd(), 'database', 'datey_multibarberia.sqlite')
  ];
  return candidatos.find(p => fs.existsSync(p)) || candidatos[0];
}

function obtenerInstanciaRaw() {
  if (typeof dbMod.getDb === 'function') {
    const inst = dbMod.getDb();
    if (inst) return inst;
  }
  if (dbMod.db && typeof dbMod.db.prepare === 'function') {
    return dbMod.db;
  }
  return null;
}

function crearAdaptadorDb(rawDb) {
  if (typeof dbMod.queryAll === 'function' && typeof dbMod.runSql === 'function') {
    return {
      queryAll: dbMod.queryAll,
      queryOne: dbMod.queryOne || ((sql, params = []) => (dbMod.queryAll(sql, params)[0] || null)),
      runSql: dbMod.runSql,
      save: () => {
        if (typeof dbMod.saveDatabase === 'function') dbMod.saveDatabase();
      }
    };
  }

  return {
    queryAll(sql, params = []) {
      const stmt = rawDb.prepare(sql);
      if (params && params.length) stmt.bind(params);
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      stmt.free();
      return rows;
    },
    queryOne(sql, params = []) {
      const rows = this.queryAll(sql, params);
      return rows.length > 0 ? rows[0] : null;
    },
    runSql(sql, params = []) {
      if (params && params.length) {
        const stmt = rawDb.prepare(sql);
        stmt.run(params);
        stmt.free();
      } else {
        rawDb.run(sql);
      }
    },
    save() {
      if (typeof dbMod.saveDatabase === 'function') {
        dbMod.saveDatabase();
      } else if (typeof rawDb.export === 'function') {
        const ruta = resolverArchivoSqlite();
        fs.writeFileSync(ruta, Buffer.from(rawDb.export()));
      }
    }
  };
}

async function esperarAdaptadorDb(maxIntentos = 30) {
  if (typeof dbMod.queryAll === 'function') {
    return crearAdaptadorDb(null);
  }

  let raw = obtenerInstanciaRaw();
  if (raw) return crearAdaptadorDb(raw);

  for (let i = 0; i < maxIntentos; i++) {
    await new Promise(r => setTimeout(r, 250));
    raw = obtenerInstanciaRaw();
    if (raw) return crearAdaptadorDb(raw);
    if (typeof dbMod.queryAll === 'function') return crearAdaptadorDb(null);
  }

  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const ruta = resolverArchivoSqlite();
  const buffer = fs.existsSync(ruta) ? fs.readFileSync(ruta) : null;
  const fallbackDb = buffer ? new SQL.Database(buffer) : new SQL.Database();
  return crearAdaptadorDb(fallbackDb);
}

async function runMlMigration() {
  try {
    const adapter = await esperarAdaptadorDb();

    const tablas = adapter.queryAll("SELECT name FROM sqlite_master WHERE type='table' AND name='citas'");
    if (!tablas.length) return;

    const cols = adapter.queryAll("PRAGMA table_info(citas)");
    const colNames = cols.map(c => c.name);

    if (!colNames.includes('creado_en')) {
      adapter.runSql("ALTER TABLE citas ADD COLUMN creado_en TEXT");
      adapter.runSql("UPDATE citas SET creado_en = datetime(fecha, '-2 days') WHERE creado_en IS NULL");
    }

    if (!colNames.includes('recordatorio_enviado')) {
      adapter.runSql("ALTER TABLE citas ADD COLUMN recordatorio_enviado INTEGER DEFAULT 1");
    }

    const negocios = adapter.queryAll("SELECT id FROM negocios");
    negocios.forEach(neg => {
      const countRow = adapter.queryOne("SELECT COUNT(*) AS total FROM citas WHERE negocio_id = ?", [neg.id]);
      if (countRow && countRow.total >= 12) return;

      const servicios = adapter.queryAll("SELECT id, duracion_min FROM servicios WHERE negocio_id = ? AND activo = 1", [neg.id]);
      if (!servicios.length) return;

      const clientes = [
        { nombre: 'Carlos Mendoza', tel: '2291458890' },
        { nombre: 'Luis Ángel Pérez', tel: '2292103344' },
        { nombre: 'Jorge Ramírez', tel: '2291987712' },
        { nombre: 'Miguel Torres', tel: '2293012299' },
        { nombre: 'Andrés Herrera', tel: '2291674401' },
        { nombre: 'Fernando Gómez', tel: '2292889910' },
        { nombre: 'Diego Morales', tel: '2291345567' },
        { nombre: 'Sofía Castro', tel: '2294127890' }
      ];

      const horas = ['10:00', '11:30', '13:00', '16:00', '17:00', '18:30'];
      const hoy = new Date();

      for (let i = 1; i <= 30; i++) {
        const diasAtras = (i % 42) + 1;
        const fechaCita = new Date(hoy);
        fechaCita.setDate(hoy.getDate() - diasAtras);
        if (fechaCita.getDay() === 0) fechaCita.setDate(fechaCita.getDate() - 1);

        const diaSem = fechaCita.getDay();
        const anticipacion = (diaSem === 5 || diaSem === 6) ? (i % 8) + 1 : (i % 4) + 1;
        const recordatorio = (i % 4 === 0) ? 0 : 1;

        let estado = 'Atendida';
        if (recordatorio === 0 && anticipacion >= 5) {
          estado = (i % 2 === 0) ? 'No asistió' : 'Cancelada';
        } else if (i % 9 === 0) {
          estado = 'Cancelada';
        }

        const cli = clientes[i % clientes.length];
        const srv = servicios[i % servicios.length];
        const horaIni = horas[i % horas.length];
        const [hh, mm] = horaIni.split(':').map(Number);
        const finMin = hh * 60 + mm + (srv.duracion_min || 30);
        const horaFin = `${String(Math.floor(finMin / 60)).padStart(2, '0')}:${String(finMin % 60).padStart(2, '0')}`;

        const fechaISO = fechaCita.toISOString().slice(0, 10);
        const creadoDate = new Date(fechaCita);
        creadoDate.setDate(fechaCita.getDate() - anticipacion);
        const creadoISO = creadoDate.toISOString().slice(0, 19).replace('T', ' ');
        const folio = `DTY-H${neg.id}${String(100 + i)}`;

        adapter.runSql(
          `INSERT OR IGNORE INTO citas
           (folio, negocio_id, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, hora_fin, estado, notas, creado_en, recordatorio_enviado)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [folio, neg.id, srv.id, cli.nombre, cli.tel, fechaISO, horaIni, horaFin, estado, 'Registro histórico analítico', creadoISO, recordatorio]
        );
      }

      for (let j = 1; j <= 5; j++) {
        const fechaFut = new Date(hoy);
        fechaFut.setDate(hoy.getDate() + (j % 3));
        if (fechaFut.getDay() === 0) fechaFut.setDate(fechaFut.getDate() + 1);

        const cli = clientes[(j * 2) % clientes.length];
        const srv = servicios[j % servicios.length];
        const horaIni = horas[(j + 2) % horas.length];
        const [hh, mm] = horaIni.split(':').map(Number);
        const finMin = hh * 60 + mm + (srv.duracion_min || 30);
        const horaFin = `${String(Math.floor(finMin / 60)).padStart(2, '0')}:${String(finMin % 60).padStart(2, '0')}`;
        const anticipacion = (j === 2 || j === 4) ? 7 : 1;
        const recordatorio = (j === 2 || j === 4) ? 0 : 1;

        const fechaISO = fechaFut.toISOString().slice(0, 10);
        const creadoDate = new Date(fechaFut);
        creadoDate.setDate(fechaFut.getDate() - anticipacion);
        const creadoISO = creadoDate.toISOString().slice(0, 19).replace('T', ' ');
        const folio = `DTY-P${neg.id}${String(200 + j)}`;

        adapter.runSql(
          `INSERT OR IGNORE INTO citas
           (folio, negocio_id, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, hora_fin, estado, notas, creado_en, recordatorio_enviado)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [folio, neg.id, srv.id, cli.nombre, cli.tel, fechaISO, horaIni, horaFin, 'Pendiente', 'Cita próxima evaluable por ML', creadoISO, recordatorio]
        );
      }
    });

    adapter.save();
    console.log('[Datey ML] Módulo de Ciencia de Datos y Machine Learning listo en /admin/inteligencia');
  } catch (err) {
    console.error('[Datey ML] Aviso en inicialización:', err.message);
  }
}

module.exports = { runMlMigration, esperarAdaptadorDb };
