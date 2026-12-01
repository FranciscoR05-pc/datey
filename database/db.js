const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');

// En Render usarás DB_PATH=/var/data/datey_multibarberia.sqlite (disco persistente)
// En local seguirá usando la carpeta actual por defecto
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'datey_multibarberia.sqlite');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

// Asegurar que la carpeta destino exista antes de guardar
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const crypto = require('crypto');
const initSqlJs = require('sql.js');

const DB_PATH = path.join(__dirname, 'datey_multibarberia.sqlite');
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

let dbInstance = null;

function hashPassword(password) {
  return crypto.createHash('sha256').update('datey_salt_' + String(password)).digest('hex');
}

function saveDatabase() {
  if (!dbInstance) return;
  const data = dbInstance.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function queryAll(sql, params = []) {
  const stmt = dbInstance.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function runSql(sql, params = []) {
  dbInstance.run(sql, params);
  const res = queryOne('SELECT last_insert_rowid() AS id');
  saveDatabase();
  return res ? res.id : null;
}

function getTodayISO(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function seedDefaultScheduleForBusiness(negocioId) {
  const horarios = [
    [1, 'Lunes', '09:00', '20:00', 1],
    [2, 'Martes', '09:00', '20:00', 1],
    [3, 'Miércoles', '09:00', '20:00', 1],
    [4, 'Jueves', '09:00', '20:00', 1],
    [5, 'Viernes', '09:00', '20:00', 1],
    [6, 'Sábado', '09:00', '18:00', 1],
    [0, 'Domingo', '10:00', '15:00', 0]
  ];
  for (const h of horarios) {
    runSql(
      'INSERT INTO horarios_semanales (negocio_id, dia_semana, nombre_dia, hora_apertura, hora_cierre, activo) VALUES (?, ?, ?, ?, ?, ?)',
      [negocioId, ...h]
    );
  }
}

async function initDatabase() {
  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    dbInstance = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    dbInstance = new SQL.Database();
  }

  const schema = fs.readFileSync(SCHEMA_PATH, 'utf-8');
  dbInstance.exec(schema);

  const existingBiz = queryOne('SELECT id FROM negocios LIMIT 1');
  if (!existingBiz) {
    const today = getTodayISO(0);
    const tomorrow = getTodayISO(1);

    // ========================================================================
    // SUCURSAL 1: Barbería & Estudio "El Clásico"
    // ========================================================================
    const biz1Id = runSql(
      `INSERT INTO negocios (nombre, slug, usuario, email, password_hash, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, plan)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'Barbería & Estudio "El Clásico"',
        'barberia-el-clasico',
        'elclasico',
        'clasico@datey.mx',
        hashPassword('123456'),
        'Barbería Tradicional',
        'Cortes clásicos y modernos, ritual de barba con toalla caliente y atención puntual sin filas.',
        '¡Martes de Corte + Barba por $250 MXN! Aceptamos pago con tarjeta y transferencia.',
        'Av. Independencia #412, Centro, Veracruz, Ver.',
        '2294189023',
        '@elclasicobarber.ver',
        'indigo',
        'Plan Pro ($199 MXN/mes)'
      ]
    );

    const s1_1 = runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [biz1Id, 'Corte Clásico + Arreglo de Barba', 'Corte a tijera o máquina, perfilado con navaja y toalla caliente.', 280, 45]
    );
    const s1_2 = runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [biz1Id, 'Corte de Cabello Caballero', 'Desvanecido (fade), escolar o clásico con lavado exprés.', 180, 30]
    );
    const s1_3 = runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [biz1Id, 'Ritual de Barba y Mascarilla', 'Exfoliación facial, vaporizador y aceites hidratantes.', 150, 25]
    );

    seedDefaultScheduleForBusiness(biz1Id);

    runSql(
      'INSERT INTO bloqueos_horarios (negocio_id, fecha, hora_inicio, hora_fin, motivo) VALUES (?, ?, ?, ?, ?)',
      [biz1Id, today, '14:00', '15:00', 'Hora de comida del personal']
    );

    const citasBiz1 = [
      ['DTY-1001', biz1Id, s1_2, 'Luis Ángel Hernández', '2291457820', today, '10:00', '10:30', 'Atendida', 'Cliente frecuente'],
      ['DTY-1002', biz1Id, s1_1, 'Carlos Mendoza López', '2293124589', today, '11:30', '12:15', 'Confirmada', 'Reservado en línea'],
      ['DTY-1003', biz1Id, s1_3, 'Jorge Alberto Ruiz', '2298871044', today, '16:00', '16:25', 'Pendiente', '']
    ];
    for (const c of citasBiz1) {
      runSql(
        `INSERT INTO citas (folio, negocio_id, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, hora_fin, estado, notas)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c
      );
    }

    runSql(
      `INSERT INTO mensajes_whatsapp (negocio_id, cita_id, telefono_destino, cliente_nombre, tipo, mensaje, estado_envio)
       VALUES (?, 2, ?, ?, 'confirmacion', ?, 'Enviado Automáticamente (Bot Activo)')`,
      [
        biz1Id,
        '+52 2293124589',
        'Carlos Mendoza López',
        `¡Hola *Carlos Mendoza López*! ✅ Tu cita en *Barbería & Estudio "El Clásico"* ha quedado confirmada automáticamente.

• *Folio:* DTY-1002
• *Servicio:* Corte Clásico + Arreglo de Barba
• *Fecha:* ${today}
• *Horario:* 11:30 - 12:15 hrs
• *Total en local:* $280.00 MXN`
      ]
    );

    // ========================================================================
    // SUCURSAL 2: Urban Cutz Barber Studio
    // ========================================================================
    const biz2Id = runSql(
      `INSERT INTO negocios (nombre, slug, usuario, email, password_hash, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, plan)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'Urban Cutz Barber Studio',
        'urban-cutz',
        'urbancutz',
        'urban@datey.mx',
        hashPassword('123456'),
        'Barbería Urbana & Estilo',
        'Especialistas en High Fade, diseños freestyle, pigmentación de barba y estilo urbano.',
        'Llega 5 minutos antes de tu cita. Incluye bebida de cortesía.',
        'Blvd. Adolfo Ruiz Cortines #1820, Boca del Río, Ver.',
        '2299104477',
        '@urbancutz.studio',
        'emerald',
        'Plan Pro ($199 MXN/mes)'
      ]
    );

    const s2_1 = runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [biz2Id, 'Urban Fade + Perfilado de Ceja', 'Degradado de precisión con navaja y diseño de ceja.', 220, 40]
    );
    const s2_2 = runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [biz2Id, 'Combo VIP (Corte + Barba + Ozono)', 'Servicio completo con vapor de ozono y mascarilla negra.', 350, 60]
    );
    const s2_3 = runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [biz2Id, 'Corte Express Escolar / Ejecutivo', 'Corte rápido y limpio sin espera.', 160, 30]
    );

    seedDefaultScheduleForBusiness(biz2Id);

    runSql(
      'INSERT INTO bloqueos_horarios (negocio_id, fecha, hora_inicio, hora_fin, motivo) VALUES (?, ?, ?, ?, ?)',
      [biz2Id, today, '15:00', '16:00', 'Sanitización de estaciones']
    );

    const citasBiz2 = [
      ['DTY-2001', biz2Id, s2_1, 'Marco Antonio Silva', '2292338190', today, '11:00', '11:40', 'Confirmada', ''],
      ['DTY-2002', biz2Id, s2_2, 'Kevin Morales P.', '2296540012', today, '13:00', '14:00', 'Confirmada', ''],
      ['DTY-2003', biz2Id, s2_3, 'Héctor Domínguez', '2293019988', tomorrow, '10:30', '11:00', 'Confirmada', '']
    ];
    for (const c of citasBiz2) {
      runSql(
        `INSERT INTO citas (folio, negocio_id, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, hora_fin, estado, notas)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c
      );
    }
  }

  saveDatabase();
  return { queryAll, queryOne, runSql, saveDatabase, hashPassword, seedDefaultScheduleForBusiness };
}

module.exports = { initDatabase };