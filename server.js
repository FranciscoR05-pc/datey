require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

// ENDPOINT PARA EL COBRO DE LA SUSCRIPCION
const Stripe = require('stripe');
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

const { initDatabase } = require('./database/db');
const whatsappBot = require('./services/whatsappBot');
const { runMlMigration } = require('./database/ml_migration');
const inteligenciaRouter = require('./routes/inteligencia');

const app = express();
app.set('trust proxy', 1); // Necesario en Render para que req.protocol detecte HTTPS
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '15mb' }));

function parseCookies(req) {
  const list = {};
  const rc = req.headers.cookie;
  if (!rc) return list;
  rc.split(';').forEach((cookie) => {
    const parts = cookie.split('=');
    const key = parts.shift().trim();
    const val = decodeURIComponent(parts.join('='));
    if (key) list[key] = val;
  });
  return list;
}

function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(totalMinutes) {
  const h = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const m = String(totalMinutes % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function intervalsOverlap(startA, endA, startB, endB) {
  return startA < endB && endA > startB;
}

function getDayOfWeekFromISO(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
}

function generateSlug(nombre, db) {
  let base = nombre
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  if (!base) base = 'barberia-datey';

  let candidate = base;
  let counter = 2;
  while (db.queryOne('SELECT id FROM negocios WHERE slug = ?', [candidate])) {
    candidate = `${base}-${counter}`;
    counter++;
  }
  return candidate;
}

function generateUsername(rawUser, nombre, db) {
  let base = (rawUser || nombre)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]+/g, '')
    .slice(0, 20);
  if (!base) base = 'barberia';

  let candidate = base;
  let counter = 2;
  while (db.queryOne('SELECT id FROM negocios WHERE usuario = ?', [candidate])) {
    candidate = `${base}${counter}`;
    counter++;
  }
  return candidate;
}

async function startServer() {
  const db = await initDatabase();

  try {
    db.runSql("ALTER TABLE negocios ADD COLUMN fotos_json TEXT DEFAULT '[]'");
  } catch (e) {
    // La columna ya existe
  }

  await runMlMigration();

  // Inicializar servicio de Chatbot WhatsApp solo si está habilitado
  if (process.env.ENABLE_WHATSAPP !== 'false') {
    whatsappBot.initialize(db);
  } else {
    console.log('[DATEY] Bot de WhatsApp deshabilitado por variable ENABLE_WHATSAPP=false');
  }

  // Protección estricta a nivel servidor: ningún usuario sin sesión de administrador puede abrir admin.html
  app.use((req, res, next) => {
    if (req.path === '/admin.html' || req.path === '/admin') {
      const cookies = parseCookies(req);
      const token = cookies.datey_session;
      if (!token) {
        return res.redirect('/');
      }
      const session = db.queryOne('SELECT negocio_id FROM sesiones WHERE token = ?', [token]);
      if (!session) {
        res.setHeader('Set-Cookie', buildSessionCookie('', 0));
        return res.redirect('/');
      }
    }
    next();
  });

  // Ruta privada exclusiva para inicio de sesión de administradores/dueños
  app.get('/acceso-admin', (req, res) => {
    const cookies = parseCookies(req);
    if (cookies.datey_session) {
      const session = db.queryOne('SELECT negocio_id FROM sesiones WHERE token = ?', [cookies.datey_session]);
      if (session) {
        return res.redirect('/admin.html');
      }
    }
    res.sendFile(path.join(__dirname, 'public', 'acceso-admin.html'));
  });

  app.use(express.static(path.join(__dirname, 'public')));
// Carpeta persistente para fotos de los locales (en Render será /var/data/uploads)
  const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, 'public', 'uploads');
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  app.use('/uploads', express.static(UPLOADS_DIR));
  app.use(inteligenciaRouter);

  // Middleware de autenticación API (acepta Bearer Token o Cookie HttpOnly)
  function requireAuth(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const cookies = parseCookies(req);
    const token = bearerToken || cookies.datey_session;

    if (!token) {
      return res.status(401).json({ error: 'Acceso denegado. Se requiere autenticación de administrador.' });
    }
    const session = db.queryOne('SELECT negocio_id FROM sesiones WHERE token = ?', [token]);
    if (!session) {
      return res.status(401).json({ error: 'Sesión expirada o inválida.' });
    }
    req.negocioId = session.negocio_id;
    req.token = token;
    next();
  }


  // ==========================================================================
  // VERIFICACIÓN TELEFÓNICA MEDIANTE CÓDIGO OTP (6 DÍGITOS)
  // ==========================================================================
  const otpStore = new Map(); // telefono (10 dígitos) -> { code, expiresAt, verified }

  function cleanPhone10(raw) {
    const digits = String(raw || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }

  // Solicitar código OTP (sirve tanto para registro como para cambio de clave/teléfono)
  app.post('/api/auth/otp/solicitar', async (req, res) => {
    const phone = cleanPhone10(req.body.telefono);
    const motivo = req.body.motivo || 'verificación de cuenta';

    if (phone.length !== 10) {
      return res.status(400).json({ error: 'Ingresa un número telefónico válido de 10 dígitos.' });
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    otpStore.set(phone, {
      code,
      expiresAt: Date.now() + 5 * 60 * 1000, // 5 minutos
      verified: false
    });

    const mensajeOtp =
      `🔐 *Datey — Código de Verificación*\n\n` +
      `Tu código de seguridad para *${motivo}* es: *${code}*\n\n` +
      `Válido por 5 minutos. No compartas este código con nadie.`;

    // Intentar enviar por WhatsApp Web si el bot está conectado
    let enviadoPorWa = false;
    if (whatsappBot.client && whatsappBot.status === 'connected') {
      try {
        const chatId = whatsappBot.formatChatId(phone);
        await whatsappBot.client.sendMessage(chatId, mensajeOtp);
        enviadoPorWa = true;
      } catch (e) {
        console.error('[OTP WhatsApp] Error al enviar:', e.message);
      }
    }

    console.log(`[DATEY OTP] Teléfono: +52 ${phone} | Código: ${code} | WA: ${enviadoPorWa ? 'Enviado' : 'Cola/Demo'}`);

    res.json({
      ok: true,
      enviadoPorWa,
      // Se incluye demo_code para pruebas locales/presentación si WA no está vinculado
      demo_code: enviadoPorWa ? null : code,
      mensaje: enviadoPorWa
        ? `Código enviado por WhatsApp al +52 ${phone}.`
        : `Código generado para +52 ${phone} (Revisa consola o banner de prueba).`
    });
  });

  // Validar código OTP
  app.post('/api/auth/otp/verificar', (req, res) => {
    const phone = cleanPhone10(req.body.telefono);
    const code = String(req.body.codigo || '').trim();

    const record = otpStore.get(phone);
    if (!record) {
      return res.status(400).json({ error: 'Primero solicita un código de verificación para este número.' });
    }
    if (Date.now() > record.expiresAt) {
      otpStore.delete(phone);
      return res.status(400).json({ error: 'El código ha expirado. Solicita uno nuevo.' });
    }
    if (record.code !== code) {
      return res.status(400).json({ error: 'El código ingresado es incorrecto.' });
    }

    record.verified = true;
    otpStore.set(phone, record);
    res.json({ ok: true, verificado: true });
  });

  // ==========================================================================
  // AUTENTICACIÓN DE ADMINISTRADORES (PRIVADA)
  // ==========================================================================
  app.post('/api/auth/register', (req, res) => {
    const { nombre, usuario, email, password, telefono, giro, direccion } = req.body;
    if (!nombre || !email || !password || !telefono) {
      return res.status(400).json({ error: 'Nombre del negocio, correo, contraseña y teléfono son obligatorios.' });
    }
    if (String(password).length < 4) {
      return res.status(400).json({ error: 'La contraseña debe tener al menos 4 caracteres.' });
    }

    const phone10 = cleanPhone10(telefono);
    const otpRec = otpStore.get(phone10);
    if (!otpRec || !otpRec.verified || Date.now() > otpRec.expiresAt) {
      return res.status(403).json({ error: 'Debes verificar tu número telefónico con el código OTP antes de registrar el negocio.' });
    }
    otpStore.delete(phone10);

    const cleanEmail = email.trim().toLowerCase();
    const existingEmail = db.queryOne('SELECT id FROM negocios WHERE email = ?', [cleanEmail]);
    if (existingEmail) {
      return res.status(409).json({ error: 'Ya existe una cuenta registrada con ese correo electrónico.' });
    }

    const cleanUsuario = generateUsername(usuario, nombre, db);
    if (usuario && db.queryOne('SELECT id FROM negocios WHERE usuario = ?', [usuario.trim().toLowerCase()])) {
      return res.status(409).json({ error: 'Ese nombre de usuario ya está en uso. Elige otro.' });
    }

    const slug = generateSlug(nombre, db);
    const bizId = db.runSql(
      `INSERT INTO negocios (nombre, slug, usuario, email, password_hash, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, plan, fotos_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, '', 'indigo', 'Plan Básico (Gratis)', '[]')`,
      [
        nombre.trim(),
        slug,
        cleanUsuario,
        cleanEmail,
        db.hashPassword(password),
        (giro || 'Barbería').trim(),
        'Reserva tu cita en línea en segundos, sin filas ni esperas.',
        (direccion || 'Veracruz, Ver.').trim(),
        telefono.trim()
      ]
    );

    db.seedDefaultScheduleForBusiness(bizId);
    db.runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [bizId, 'Corte de Cabello', 'Corte profesional personalizado con reservación previa.', 180, 30]
    );

    const token = crypto.randomBytes(24).toString('hex');
    db.runSql('INSERT INTO sesiones (token, negocio_id) VALUES (?, ?)', [token, bizId]);

    res.setHeader('Set-Cookie', buildSessionCookie(token));

    const negocio = db.queryOne(
      'SELECT id, nombre, slug, usuario, email, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, plan, fotos_json FROM negocios WHERE id = ?',
      [bizId]
    );
    res.status(201).json({ token, negocio });
  });

  app.post('/api/auth/login', (req, res) => {
    const { identifier, email, password } = req.body;
    const rawId = (identifier || email || '').trim().toLowerCase();
    if (!rawId || !password) {
      return res.status(400).json({ error: 'Ingresa tu usuario o correo y tu contraseña.' });
    }

    const user = db.queryOne(
      'SELECT * FROM negocios WHERE LOWER(usuario) = ? OR LOWER(email) = ?',
      [rawId, rawId]
    );
    if (!user || user.password_hash !== db.hashPassword(password)) {
      return res.status(401).json({ error: 'Usuario/correo o contraseña incorrectos.' });
    }

    const token = crypto.randomBytes(24).toString('hex');
    db.runSql('INSERT INTO sesiones (token, negocio_id) VALUES (?, ?)', [token, user.id]);

    res.setHeader('Set-Cookie', buildSessionCookie(token));

    const { password_hash, ...safeBiz } = user;
    res.json({ token, negocio: safeBiz });
  });

  app.post('/api/auth/logout', requireAuth, (req, res) => {
    db.runSql('DELETE FROM sesiones WHERE token = ?', [req.token]);
    res.setHeader('Set-Cookie', buildSessionCookie('', 0));
    res.json({ message: 'Sesión cerrada.' });
  });

  // ==========================================================================
  // ENDPOINTS PÚBLICOS (100% ORIENTADOS AL CLIENTE, SIN ACCESO ADMIN)
  // ==========================================================================
  app.get('/api/public/negocios', (req, res) => {
    const list = db.queryAll(`
      SELECT n.id, n.nombre, n.slug, n.giro, n.descripcion, n.aviso_destacado, n.direccion, n.telefono, n.instagram, n.color_tema, n.fotos_json,
             (SELECT COUNT(*) FROM servicios s WHERE s.negocio_id = n.id AND s.activo = 1) AS total_servicios
      FROM negocios n
      ORDER BY n.id ASC
    `);
    res.json(list);
  });

  app.get('/api/public/negocio/:slug', (req, res) => {
    const biz = db.queryOne(
      'SELECT id, nombre, slug, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, fotos_json FROM negocios WHERE slug = ?',
      [req.params.slug]
    );
    if (!biz) return res.status(404).json({ error: 'Local no encontrado.' });

    const servicios = db.queryAll(
      'SELECT * FROM servicios WHERE negocio_id = ? AND activo = 1 ORDER BY id ASC',
      [biz.id]
    );
    res.json({ negocio: biz, servicios });
  });

  app.get('/api/public/disponibilidad', (req, res) => {
    const { slug, fecha, servicio_id } = req.query;
    if (!slug || !fecha) {
      return res.status(400).json({ error: 'Negocio y fecha son obligatorios.' });
    }

    const biz = db.queryOne('SELECT id FROM negocios WHERE slug = ?', [slug]);
    if (!biz) return res.status(404).json({ error: 'Local no encontrado.' });

    const servicio = servicio_id
      ? db.queryOne('SELECT * FROM servicios WHERE id = ? AND negocio_id = ?', [servicio_id, biz.id])
      : db.queryOne('SELECT * FROM servicios WHERE negocio_id = ? AND activo = 1 LIMIT 1', [biz.id]);

    const duracion = servicio ? servicio.duracion_min : 30;
    const diaSemana = getDayOfWeekFromISO(fecha);
    const horarioDia = db.queryOne(
      'SELECT * FROM horarios_semanales WHERE negocio_id = ? AND dia_semana = ?',
      [biz.id, diaSemana]
    );

    if (!horarioDia || !horarioDia.activo) {
      return res.json({ cerrado: true, mensaje: 'Este local permanece cerrado el día seleccionado.', slots: [] });
    }

    const citasDia = db.queryAll(
      `SELECT hora_inicio, hora_fin FROM citas WHERE negocio_id = ? AND fecha = ? AND estado != 'Cancelada'`,
      [biz.id, fecha]
    );
    const bloqueosDia = db.queryAll(
      'SELECT hora_inicio, hora_fin, motivo FROM bloqueos_horarios WHERE negocio_id = ? AND fecha = ?',
      [biz.id, fecha]
    );

    const openMin = timeToMinutes(horarioDia.hora_apertura);
    const closeMin = timeToMinutes(horarioDia.hora_cierre);
    const step = 30;
    const slots = [];

    for (let current = openMin; current + duracion <= closeMin; current += step) {
      const slotStart = current;
      const slotEnd = current + duracion;
      const horaStr = minutesToTime(slotStart);

      const blockedObj = bloqueosDia.find((b) =>
        intervalsOverlap(slotStart, slotEnd, timeToMinutes(b.hora_inicio), timeToMinutes(b.hora_fin))
      );
      const occupied = citasDia.some((c) =>
        intervalsOverlap(slotStart, slotEnd, timeToMinutes(c.hora_inicio), timeToMinutes(c.hora_fin))
      );

      let estado = 'disponible';
      let detalle = 'Disponible';
      if (blockedObj) {
        estado = 'bloqueado';
        detalle = blockedObj.motivo;
      } else if (occupied) {
        estado = 'ocupado';
        detalle = 'Horario reservado';
      }

      slots.push({ hora: horaStr, hora_fin: minutesToTime(slotEnd), estado, detalle });
    }

    res.json({ cerrado: false, horario: horarioDia, duracion_min: duracion, slots });
  });

  app.post('/api/public/citas', async (req, res) => {
    const { slug, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, notas } = req.body;
    if (!slug || !servicio_id || !cliente_nombre || !cliente_whatsapp || !fecha || !hora_inicio) {
      return res.status(400).json({ error: 'Todos los datos del cliente, servicio, fecha y hora son obligatorios.' });
    }

    const biz = db.queryOne('SELECT * FROM negocios WHERE slug = ?', [slug]);
    if (!biz) return res.status(404).json({ error: 'Local no encontrado.' });

    const servicio = db.queryOne('SELECT * FROM servicios WHERE id = ? AND negocio_id = ?', [servicio_id, biz.id]);
    if (!servicio) return res.status(404).json({ error: 'El servicio seleccionado no pertenece a este local.' });

    const startMin = timeToMinutes(hora_inicio);
    const endMin = startMin + servicio.duracion_min;
    const hora_fin = minutesToTime(endMin);

    const bloqueos = db.queryAll('SELECT * FROM bloqueos_horarios WHERE negocio_id = ? AND fecha = ?', [biz.id, fecha]);
    if (bloqueos.some((b) => intervalsOverlap(startMin, endMin, timeToMinutes(b.hora_inicio), timeToMinutes(b.hora_fin)))) {
      return res.status(409).json({ error: 'El horario seleccionado está bloqueado por el negocio.' });
    }

    const citasExistentes = db.queryAll(
      `SELECT * FROM citas WHERE negocio_id = ? AND fecha = ? AND estado != 'Cancelada'`,
      [biz.id, fecha]
    );
    if (citasExistentes.some((c) => intervalsOverlap(startMin, endMin, timeToMinutes(c.hora_inicio), timeToMinutes(c.hora_fin)))) {
      return res.status(409).json({ error: 'Ese horario acaba de ser ocupado. Por favor elige otro.' });
    }

    const folio = `DTY-${Math.floor(1000 + Math.random() * 9000)}`;
    const id = db.runSql(
      `INSERT INTO citas (folio, negocio_id, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, hora_fin, estado, notas)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmada', ?)`,
      [folio, biz.id, servicio.id, cliente_nombre.trim(), cliente_whatsapp.trim(), fecha, hora_inicio, hora_fin, (notas || '').trim()]
    );

    const created = db.queryOne(
      `SELECT c.*, s.nombre AS servicio_nombre, s.precio AS servicio_precio, s.duracion_min AS servicio_duracion
       FROM citas c JOIN servicios s ON c.servicio_id = s.id WHERE c.id = ?`,
      [id]
    );

    // Envío automático de confirmación por Chatbot de WhatsApp
    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const whatsappLog = await whatsappBot.sendAutoMessage({
      db,
      negocio: biz,
      cita: created,
      tipo: 'confirmacion',
      baseUrl
    });

    res.status(201).json({ ...created, whatsapp_notificacion: whatsappLog });
  });

  // ==========================================================================
  // ENDPOINTS PROTEGIDOS DEL ADMINISTRADOR
  // ==========================================================================
  app.get('/api/admin/negocio', requireAuth, (req, res) => {
    const biz = db.queryOne(
      'SELECT id, nombre, slug, usuario, email, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, plan, fotos_json FROM negocios WHERE id = ?',
      [req.negocioId]
    );
    res.json(biz);
  });

  app.put('/api/admin/negocio', requireAuth, (req, res) => {
    const { nombre, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, new_password } = req.body;
    if (!nombre || !telefono) {
      return res.status(400).json({ error: 'El nombre del local y teléfono son obligatorios.' });
    }
    const allowedThemes = ['indigo', 'emerald', 'slate', 'amber', 'rose'];
    const safeTheme = allowedThemes.includes(color_tema) ? color_tema : 'indigo';

    db.runSql(
      `UPDATE negocios
       SET nombre = ?, giro = ?, descripcion = ?, aviso_destacado = ?, direccion = ?, telefono = ?, instagram = ?, color_tema = ?
       WHERE id = ?`,
      [
        nombre.trim(),
        (giro || '').trim(),
        (descripcion || '').trim(),
        (aviso_destacado || '').trim(),
        (direccion || '').trim(),
        telefono.trim(),
        (instagram || '').trim(),
        safeTheme,
        req.negocioId
      ]
    );

    const currentBiz = db.queryOne('SELECT telefono FROM negocios WHERE id = ?', [req.negocioId]);
    const oldPhone10 = cleanPhone10(currentBiz?.telefono);
    const newPhone10 = cleanPhone10(telefono);
    const cambiaPassword = new_password && String(new_password).trim().length >= 4;
    const cambiaTelefono = oldPhone10 !== newPhone10;

    if (cambiaPassword || cambiaTelefono) {
      const targetPhone = cambiaTelefono ? newPhone10 : oldPhone10;
      const otpRec = otpStore.get(targetPhone);
      if (!otpRec || !otpRec.verified || Date.now() > otpRec.expiresAt) {
        return res.status(403).json({
          requireOtp: true,
          targetPhone,
          error: 'Para cambiar tu contraseña o teléfono debes validar primero el código OTP enviado a tu número.'
        });
      }
      otpStore.delete(targetPhone);
    }

    if (cambiaPassword) {
      db.runSql('UPDATE negocios SET password_hash = ? WHERE id = ?', [db.hashPassword(new_password.trim()), req.negocioId]);
    }

    const updated = db.queryOne(
      'SELECT id, nombre, slug, usuario, email, giro, descripcion, aviso_destacado, direccion, telefono, instagram, color_tema, plan, fotos_json FROM negocios WHERE id = ?',
      [req.negocioId]
    );
    res.json(updated);
  });

  // Subida y gestión de fotos del local (hasta 4 imágenes)
  app.post('/api/admin/negocio/fotos', requireAuth, (req, res) => {
    const { imagenes } = req.body;
    if (!Array.isArray(imagenes) || imagenes.length === 0) {
      return res.status(400).json({ error: 'Selecciona al menos una imagen.' });
    }

    const biz = db.queryOne('SELECT fotos_json FROM negocios WHERE id = ?', [req.negocioId]);
    let actuales = [];
    try { actuales = JSON.parse(biz?.fotos_json || '[]'); } catch (e) { actuales = []; }

    const uploadDir = path.join(__dirname, 'public', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

    for (const dataUrl of imagenes) {
      if (actuales.length >= 4) break;
      const match = String(dataUrl).match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i);
      if (!match) continue;

      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
      const buffer = Buffer.from(match[2], 'base64');
      const fileName = `local-${req.negocioId}-${Date.now()}-${Math.floor(Math.random() * 1000)}.${ext}`;
      fs.writeFileSync(path.join(uploadDir, fileName), buffer);
      actuales.push(`/uploads/${fileName}`);
    }

    db.runSql('UPDATE negocios SET fotos_json = ? WHERE id = ?', [JSON.stringify(actuales), req.negocioId]);
    res.json({ fotos: actuales });
  });

  app.delete('/api/admin/negocio/fotos', requireAuth, (req, res) => {
    const { url } = req.body;
    const biz = db.queryOne('SELECT fotos_json FROM negocios WHERE id = ?', [req.negocioId]);
    let actuales = [];
    try { actuales = JSON.parse(biz?.fotos_json || '[]'); } catch (e) { actuales = []; }

    actuales = actuales.filter(f => f !== url);
    db.runSql('UPDATE negocios SET fotos_json = ? WHERE id = ?', [JSON.stringify(actuales), req.negocioId]);

    if (url && url.startsWith('/uploads/')) {
      const filePath = path.join(__dirname, 'public', url);
      if (fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch (e) { }
      }
    }
    res.json({ fotos: actuales });
  });

  // Chatbot WhatsApp (Estado, QR y Registro de Envíos Automáticos)
  app.get('/api/admin/whatsapp/status', requireAuth, (req, res) => {
    res.json(whatsappBot.getStatus());
  });

 app.post('/api/admin/whatsapp/init', requireAuth, async (req, res) => {
    if (process.env.ENABLE_WHATSAPP === 'false') {
      return res.status(400).json({ error: 'WhatsApp está deshabilitado en este servidor (ENABLE_WHATSAPP=false).' });
    }
    const st = await whatsappBot.initialize(db);
    res.json(st);
  });

  app.get('/api/admin/whatsapp/mensajes', requireAuth, (req, res) => {
    const rows = db.queryAll(
      'SELECT * FROM mensajes_whatsapp WHERE negocio_id = ? ORDER BY id DESC LIMIT 50',
      [req.negocioId]
    );
    res.json(rows);
  });

  // Servicios
  // ==========================================================================
  // GESTIÓN DE SERVICIOS DE LA SUCURSAL (CRUD COMPLETO)
  // ==========================================================================
  app.get('/api/admin/servicios', requireAuth, (req, res) => {
    const rows = db.queryAll(
      'SELECT * FROM servicios WHERE negocio_id = ? ORDER BY activo DESC, id ASC',
      [req.negocioId]
    );
    res.json(rows);
  });

  app.post('/api/admin/servicios', requireAuth, (req, res) => {
    const { nombre, descripcion, precio, duracion_min, categoria } = req.body;
    if (!nombre || precio === undefined || !duracion_min) {
      return res.status(400).json({ error: 'Nombre, precio y duración son obligatorios.' });
    }
    const result = db.runSql(
      `INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [
        req.negocioId,
        String(nombre).trim(),
        String(descripcion || categoria || '').trim(),
        Number(precio),
        Number(duracion_min)
      ]
    );
    res.status(201).json({ ok: true, id: result.lastInsertRowid });
  });

  app.put('/api/admin/servicios/:id', requireAuth, (req, res) => {
    const serviceId = Number(req.params.id);
    const { nombre, descripcion, precio, duracion_min, activo } = req.body;

    const existing = db.queryOne(
      'SELECT * FROM servicios WHERE id = ? AND negocio_id = ?',
      [serviceId, req.negocioId]
    );
    if (!existing) {
      return res.status(404).json({ error: 'Servicio no encontrado.' });
    }

    db.runSql(
      `UPDATE servicios
       SET nombre = ?, descripcion = ?, precio = ?, duracion_min = ?, activo = ?
       WHERE id = ? AND negocio_id = ?`,
      [
        nombre !== undefined ? String(nombre).trim() : existing.nombre,
        descripcion !== undefined ? String(descripcion).trim() : existing.descripcion,
        precio !== undefined ? Number(precio) : existing.precio,
        duracion_min !== undefined ? Number(duracion_min) : existing.duracion_min,
        activo !== undefined ? (activo ? 1 : 0) : existing.activo,
        serviceId,
        req.negocioId
      ]
    );

    res.json({ ok: true });
  });

  app.delete('/api/admin/servicios/:id', requireAuth, (req, res) => {
    const serviceId = Number(req.params.id);
    db.runSql(
      'DELETE FROM servicios WHERE id = ? AND negocio_id = ?',
      [serviceId, req.negocioId]
    );
    res.json({ ok: true });
  });

  app.post('/api/admin/servicios', requireAuth, (req, res) => {
    const { nombre, descripcion, precio, duracion_min } = req.body;
    if (!nombre || precio === undefined || Number(precio) < 0) {
      return res.status(400).json({ error: 'Nombre y precio válido son obligatorios.' });
    }
    const dur = Math.max(10, parseInt(duracion_min, 10) || 30);
    const id = db.runSql(
      'INSERT INTO servicios (negocio_id, nombre, descripcion, precio, duracion_min, activo) VALUES (?, ?, ?, ?, ?, 1)',
      [req.negocioId, nombre.trim(), (descripcion || '').trim(), Number(precio), dur]
    );
    res.status(201).json(db.queryOne('SELECT * FROM servicios WHERE id = ?', [id]));
  });

  app.put('/api/admin/servicios/:id', requireAuth, (req, res) => {
    const existing = db.queryOne('SELECT * FROM servicios WHERE id = ? AND negocio_id = ?', [req.params.id, req.negocioId]);
    if (!existing) return res.status(404).json({ error: 'Servicio no encontrado.' });

    const { nombre, descripcion, precio, duracion_min, activo } = req.body;
    db.runSql(
      `UPDATE servicios SET nombre = ?, descripcion = ?, precio = ?, duracion_min = ?, activo = ? WHERE id = ? AND negocio_id = ?`,
      [
        nombre !== undefined ? nombre.trim() : existing.nombre,
        descripcion !== undefined ? descripcion.trim() : existing.descripcion,
        precio !== undefined ? Number(precio) : existing.precio,
        duracion_min !== undefined ? Math.max(10, parseInt(duracion_min, 10)) : existing.duracion_min,
        activo !== undefined ? (activo ? 1 : 0) : existing.activo,
        req.params.id,
        req.negocioId
      ]
    );
    res.json(db.queryOne('SELECT * FROM servicios WHERE id = ?', [req.params.id]));
  });

  app.delete('/api/admin/servicios/:id', requireAuth, (req, res) => {
    const existing = db.queryOne('SELECT * FROM servicios WHERE id = ? AND negocio_id = ?', [req.params.id, req.negocioId]);
    if (!existing) return res.status(404).json({ error: 'Servicio no encontrado.' });

    const citasCount = db.queryOne('SELECT COUNT(*) AS total FROM citas WHERE servicio_id = ?', [req.params.id]);
    if (citasCount && citasCount.total > 0 && existing.activo === 1) {
      db.runSql('UPDATE servicios SET activo = 0 WHERE id = ?', [req.params.id]);
      return res.json({ message: 'Servicio desactivado para conservar historial. Haz clic en Eliminar nuevamente para borrarlo definitivamente junto con sus citas.' });
    }

    db.runSql('DELETE FROM citas WHERE servicio_id = ?', [req.params.id]);
    db.runSql('DELETE FROM servicios WHERE id = ?', [req.params.id]);
    res.json({ message: 'Servicio eliminado definitivamente.' });
  });

  // Horarios y Bloqueos
  app.get('/api/admin/horarios', requireAuth, (req, res) => {
    const rows = db.queryAll(
      `SELECT * FROM horarios_semanales WHERE negocio_id = ?
       ORDER BY CASE WHEN dia_semana = 0 THEN 7 ELSE dia_semana END ASC`,
      [req.negocioId]
    );
    res.json(rows);
  });

  app.put('/api/admin/horarios', requireAuth, (req, res) => {
    const { horarios } = req.body;
    if (!Array.isArray(horarios)) return res.status(400).json({ error: 'Formato inválido.' });
    for (const h of horarios) {
      db.runSql(
        'UPDATE horarios_semanales SET hora_apertura = ?, hora_cierre = ?, activo = ? WHERE id = ? AND negocio_id = ?',
        [h.hora_apertura, h.hora_cierre, h.activo ? 1 : 0, h.id, req.negocioId]
      );
    }
    res.json({ message: 'Horarios actualizados.' });
  });

  app.get('/api/admin/bloqueos', requireAuth, (req, res) => {
    res.json(db.queryAll('SELECT * FROM bloqueos_horarios WHERE negocio_id = ? ORDER BY fecha ASC, hora_inicio ASC', [req.negocioId]));
  });

  app.post('/api/admin/bloqueos', requireAuth, (req, res) => {
    const { fecha, hora_inicio, hora_fin, motivo } = req.body;
    if (!fecha || !hora_inicio || !hora_fin || !motivo) {
      return res.status(400).json({ error: 'Todos los campos del bloqueo son obligatorios.' });
    }
    if (timeToMinutes(hora_fin) <= timeToMinutes(hora_inicio)) {
      return res.status(400).json({ error: 'La hora de fin debe ser posterior a la de inicio.' });
    }
    const id = db.runSql(
      'INSERT INTO bloqueos_horarios (negocio_id, fecha, hora_inicio, hora_fin, motivo) VALUES (?, ?, ?, ?, ?)',
      [req.negocioId, fecha, hora_inicio, hora_fin, motivo.trim()]
    );
    res.status(201).json(db.queryOne('SELECT * FROM bloqueos_horarios WHERE id = ?', [id]));
  });

  app.delete('/api/admin/bloqueos/:id', requireAuth, (req, res) => {
    db.runSql('DELETE FROM bloqueos_horarios WHERE id = ? AND negocio_id = ?', [req.params.id, req.negocioId]);
    res.json({ message: 'Bloqueo eliminado.' });
  });

  // Citas
  app.get('/api/admin/citas', requireAuth, (req, res) => {
    const { fecha, estado } = req.query;
    let sql = `
      SELECT c.*, s.nombre AS servicio_nombre, s.precio AS servicio_precio, s.duracion_min AS servicio_duracion
      FROM citas c
      JOIN servicios s ON c.servicio_id = s.id
      WHERE c.negocio_id = ?
    `;
    const params = [req.negocioId];
    if (fecha) {
      sql += ' AND c.fecha = ?';
      params.push(fecha);
    }
    if (estado && estado !== 'Todas') {
      sql += ' AND c.estado = ?';
      params.push(estado);
    }
    sql += ' ORDER BY c.fecha ASC, c.hora_inicio ASC';
    res.json(db.queryAll(sql, params));
  });

  app.post('/api/admin/citas', requireAuth, async (req, res) => {
    const { servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, notas } = req.body;
    if (!servicio_id || !cliente_nombre || !cliente_whatsapp || !fecha || !hora_inicio) {
      return res.status(400).json({ error: 'Todos los datos son obligatorios.' });
    }
    const biz = db.queryOne('SELECT * FROM negocios WHERE id = ?', [req.negocioId]);
    const servicio = db.queryOne('SELECT * FROM servicios WHERE id = ? AND negocio_id = ?', [servicio_id, req.negocioId]);
    if (!servicio) return res.status(404).json({ error: 'Servicio no encontrado.' });

    const startMin = timeToMinutes(hora_inicio);
    const endMin = startMin + servicio.duracion_min;
    const hora_fin = minutesToTime(endMin);

    const folio = `DTY-${Math.floor(1000 + Math.random() * 9000)}`;
    const id = db.runSql(
      `INSERT INTO citas (folio, negocio_id, servicio_id, cliente_nombre, cliente_whatsapp, fecha, hora_inicio, hora_fin, estado, notas)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmada', ?)`,
      [folio, req.negocioId, servicio.id, cliente_nombre.trim(), cliente_whatsapp.trim(), fecha, hora_inicio, hora_fin, (notas || '').trim()]
    );

    const created = db.queryOne(
      `SELECT c.*, s.nombre AS servicio_nombre, s.precio AS servicio_precio
       FROM citas c JOIN servicios s ON c.servicio_id = s.id WHERE c.id = ?`,
      [id]
    );

    const baseUrl = `${req.protocol}://${req.get('host')}`;
    const whatsappLog = await whatsappBot.sendAutoMessage({
      db,
      negocio: biz,
      cita: created,
      tipo: 'confirmacion',
      baseUrl
    });

    res.status(201).json({ ...created, whatsapp_notificacion: whatsappLog });
  });

  app.put('/api/admin/citas/:id', requireAuth, async (req, res) => {
    const existing = db.queryOne(
      `SELECT c.*, s.duracion_min, s.nombre AS servicio_nombre, s.precio AS servicio_precio
       FROM citas c JOIN servicios s ON c.servicio_id = s.id
       WHERE c.id = ? AND c.negocio_id = ?`,
      [req.params.id, req.negocioId]
    );
    if (!existing) return res.status(404).json({ error: 'Cita no encontrada.' });

    const { estado, fecha, hora_inicio } = req.body;
    const newFecha = fecha || existing.fecha;
    const newStart = hora_inicio || existing.hora_inicio;
    const newEnd = hora_inicio ? minutesToTime(timeToMinutes(hora_inicio) + existing.duracion_min) : existing.hora_fin;
    const newEstado = estado || existing.estado;

    db.runSql(
      'UPDATE citas SET fecha = ?, hora_inicio = ?, hora_fin = ?, estado = ? WHERE id = ? AND negocio_id = ?',
      [newFecha, newStart, newEnd, newEstado, req.params.id, req.negocioId]
    );

    const updated = db.queryOne(
      `SELECT c.*, s.nombre AS servicio_nombre, s.precio AS servicio_precio
       FROM citas c JOIN servicios s ON c.servicio_id = s.id WHERE c.id = ?`,
      [req.params.id]
    );

    let whatsappLog = null;
    if (existing.estado !== 'Cancelada' && newEstado === 'Cancelada') {
      const biz = db.queryOne('SELECT * FROM negocios WHERE id = ?', [req.negocioId]);
      const baseUrl = `${req.protocol}://${req.get('host')}`;
      whatsappLog = await whatsappBot.sendAutoMessage({
        db,
        negocio: biz,
        cita: updated,
        tipo: 'cancelacion_admin',
        baseUrl
      });
    }

    res.json({ ...updated, whatsapp_notificacion: whatsappLog });
  });

  // Clientes y Reportes
  app.get('/api/admin/clientes', requireAuth, (req, res) => {
    const clientes = db.queryAll(`
      SELECT
        cliente_nombre,
        cliente_whatsapp,
        COUNT(c.id) AS total_citas,
        MAX(c.fecha) AS ultima_visita,
        SUM(CASE WHEN c.estado != 'Cancelada' THEN s.precio ELSE 0 END) AS gasto_total
      FROM citas c
      JOIN servicios s ON c.servicio_id = s.id
      WHERE c.negocio_id = ?
      GROUP BY cliente_whatsapp, cliente_nombre
      ORDER BY ultima_visita DESC
    `, [req.negocioId]);
    res.json(clientes);
  });

  app.get('/api/admin/reportes', requireAuth, (req, res) => {
    const resumenPorServicio = db.queryAll(`
      SELECT
        s.nombre AS servicio,
        COUNT(c.id) AS cantidad_citas,
        SUM(CASE WHEN c.estado != 'Cancelada' THEN s.precio ELSE 0 END) AS ingresos
      FROM servicios s
      LEFT JOIN citas c ON c.servicio_id = s.id
      WHERE s.negocio_id = ?
      GROUP BY s.id, s.nombre
      ORDER BY ingresos DESC
    `, [req.negocioId]);

    const totales = db.queryOne(`
      SELECT
        COUNT(c.id) AS total_citas,
        SUM(CASE WHEN c.estado = 'Atendida' THEN 1 ELSE 0 END) AS atendidas,
        SUM(CASE WHEN c.estado = 'Confirmada' THEN 1 ELSE 0 END) AS confirmadas,
        SUM(CASE WHEN c.estado = 'Cancelada' THEN 1 ELSE 0 END) AS canceladas,
        SUM(CASE WHEN c.estado != 'Cancelada' THEN s.precio ELSE 0 END) AS ingreso_total
      FROM citas c
      JOIN servicios s ON c.servicio_id = s.id
      WHERE c.negocio_id = ?
    `, [req.negocioId]);

    res.json({ totales, resumenPorServicio });
  });

  // ==========================================================================
  // SUSCRIPCIÓN PLAN PRO CON STRIPE CHECKOUT
  // ==========================================================================
  app.post('/api/admin/stripe/checkout-pro', requireAuth, async (req, res) => {
    if (!stripe) {
      return res.status(500).json({ error: 'Falta configurar STRIPE_SECRET_KEY en el archivo .env' });
    }
    try {
      const biz = db.queryOne('SELECT id, nombre, email FROM negocios WHERE id = ?', [req.negocioId]);
      const baseUrl = `${req.protocol}://${req.get('host')}`;

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer_email: biz.email,
        line_items: [
          {
            price_data: {
              currency: 'mxn',
              product_data: {
                name: 'Datey Plan Pro — Análisis de Datos & ML',
                description: `Suscripción mensual para ${biz.nombre}`
              },
              unit_amount: 19900,
              recurring: { interval: 'month' }
            },
            quantity: 1
          }
        ],
        metadata: { negocio_id: String(biz.id) },
        success_url: `${baseUrl}/admin.html?stripe_session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/admin.html?pago_cancelado=1`
      });

      res.json({ url: session.url });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/stripe/confirmar-pro', requireAuth, async (req, res) => {
    if (!stripe) return res.status(500).json({ error: 'Stripe no configurado' });
    const { session_id } = req.body;
    if (!session_id) return res.status(400).json({ error: 'Falta session_id' });

    try {
      const session = await stripe.checkout.sessions.retrieve(session_id);
      if (session.payment_status === 'paid' && String(session.metadata?.negocio_id) === String(req.negocioId)) {
        db.runSql("UPDATE negocios SET plan = 'Plan Pro (Activo)' WHERE id = ?", [req.negocioId]);
        return res.json({ ok: true, plan: 'Plan Pro (Activo)' });
      }
      res.status(400).json({ error: 'El pago aún no figura como completado.' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log('==================================================================');
    console.log(`  DATEY — Plataforma de Reservación Digital en http://localhost:${PORT}`);
    console.log(`  -> Portal Público para Clientes:        http://localhost:${PORT}`);
    console.log(`  -> Acceso Privado Administradores:      http://localhost:${PORT}/acceso-admin`);
    console.log('==================================================================');
  });
}

function buildSessionCookie(token, maxAgeSeconds = null) {
  const isProd = process.env.NODE_ENV === 'production';
  let cookie = `datey_session=${token}; Path=/; HttpOnly; SameSite=Lax`;
  if (maxAgeSeconds !== null) cookie += `; Max-Age=${maxAgeSeconds}`;
  if (isProd) cookie += '; Secure';
  return cookie;
}

startServer();