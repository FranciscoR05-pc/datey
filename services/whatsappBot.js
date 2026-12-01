const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');

let WhatsappLib = null;
try {
  WhatsappLib = require('whatsapp-web.js');
} catch (err) {
  WhatsappLib = null;
}

function findLocalBrowserExecutable() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return process.env.PUPPETEER_EXECUTABLE_PATH;
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    `${process.env.LOCALAPPDATA || ''}\\Google\\Chrome\\Application\\chrome.exe`,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || undefined;
}

class WhatsAppChatbotService {
  constructor() {
    this.client = null;
    this.status = WhatsappLib ? 'disconnected' : 'library_not_installed';
    this.qrDataUrl = null;
    this.connectedPhone = null;
    this.lastError = null;
    this.dbRef = null;
  }

  formatChatId(rawPhone) {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.length === 10) {
      return `521${digits}@c.us`;
    }
    if (digits.startsWith('52') && digits.length === 12) {
      return `521${digits.slice(2)}@c.us`;
    }
    return `${digits}@c.us`;
  }

  formatDisplayPhone(rawPhone) {
    const digits = String(rawPhone || '').replace(/\D/g, '');
    return digits.length === 10 ? `+52 ${digits}` : `+${digits}`;
  }

  async initialize(db) {
    if (db) this.dbRef = db;
    if (!WhatsappLib) {
      this.status = 'simulation_ready';
      return this.getStatus();
    }
    if (this.client && (this.status === 'initializing' || this.status === 'qr_ready' || this.status === 'connected')) {
      return this.getStatus();
    }

    try {
      this.status = 'initializing';
      this.lastError = null;
      this.qrDataUrl = null;
      const { Client, LocalAuth } = WhatsappLib;
      const executablePath = findLocalBrowserExecutable();

      this.client = new Client({
        authStrategy: new LocalAuth({
  dataPath: process.env.WWEBJS_AUTH_PATH || path.join(__dirname, '..', '.wwebjs_auth')
}), 
userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        webVersionCache: {
          type: 'remote',
          remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html',
        },
        puppeteer: {
          headless: true,
          executablePath,
          args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu'
          ]
        }
      });

      this.client.on('qr', async (qr) => {
        this.status = 'qr_ready';
        try {
          this.qrDataUrl = await QRCode.toDataURL(qr, { width: 260, margin: 2 });
        } catch (e) {
          this.qrDataUrl = null;
        }
        console.log('[WhatsApp Chatbot] Código QR generado. Escanéalo desde el Panel Administrativo -> Chatbot WhatsApp.');
      });

      this.client.on('ready', () => {
        this.status = 'connected';
        this.qrDataUrl = null;
        this.connectedPhone = this.client.info && this.client.info.wid ? this.client.info.wid.user : 'Conectado';
        console.log(`[WhatsApp Chatbot] Conectado y listo para envíos automáticos (${this.connectedPhone}).`);
      });

      this.client.on('disconnected', (reason) => {
        this.status = 'disconnected';
        this.qrDataUrl = null;
        this.connectedPhone = null;
        this.client = null;
        console.log('[WhatsApp Chatbot] Sesión desconectada:', reason);
      });

      this.client.on('message', async (msg) => {
        if (msg.fromMe || !msg.body) return;
        const text = msg.body.trim().toLowerCase();

        if (['hola', 'buenas', 'info', 'cita', 'citas', 'reagendar', 'horario', 'horarios'].some(k => text.includes(k))) {
          const reply =
            `¡Hola! 👋 Soy el asistente virtual de *Datey*.\n\n` +
            `Puedes consultar horarios disponibles, agendar o reagendar tu cita en línea las 24 horas directamente en nuestro portal:\n` +
            `👉 ${process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000'}\n\n` +
            `Si necesitas atención directa del barbero, escribe *ASESOR* y te responderemos a la brevedad.`;
          try {
            await msg.reply(reply);
          } catch (e) {
            console.error('[WhatsApp Chatbot] Error al responder mensaje entrante:', e.message);
          }
        }
      });

      this.client.initialize().catch((err) => {
        this.status = 'simulation_ready';
        this.lastError = err.message;
        this.client = null;
        console.log('[WhatsApp Chatbot] Ejecutando en modo cola local:', err.message);
      });
    } catch (err) {
      this.status = 'simulation_ready';
      this.lastError = err.message;
      this.client = null;
    }

    return this.getStatus();
  }

  getStatus() {
    return {
      status: this.status,
      libraryAvailable: Boolean(WhatsappLib),
      qrDataUrl: this.qrDataUrl,
      connectedPhone: this.connectedPhone,
      lastError: this.lastError
    };
  }

  buildMessage({ negocio, cita, tipo, baseUrl }) {
    const bookingLink = `${baseUrl || 'http://localhost:3000'}/?negocio=${encodeURIComponent(negocio.slug)}`;

    if (tipo === 'cancelacion_admin') {
      return (
        `Hola *${cita.cliente_nombre}*, te escribimos de *${negocio.nombre}*. 😔\n\n` +
        `Lamentamos mucho informarte que, debido a un imprevisto en nuestra agenda, tuvimos que cancelar tu cita (Folio *#${cita.folio}*) programada para el día *${cita.fecha}* a las *${cita.hora_inicio} hrs* (${cita.servicio_nombre || 'Servicio reservado'}).\n\n` +
        `Te ofrecemos una sincera disculpa por los inconvenientes que esto pueda ocasionarte. Si deseas reagendar en otro horario disponible, puedes hacerlo fácilmente desde nuestro enlace directo:\n` +
        `${bookingLink}\n\n` +
        `¡Muchas gracias por tu comprensión!`
      );
    }

    if (tipo === 'recordatorio') {
      return (
        `¡Hola *${cita.cliente_nombre}*! 👋 Te recordamos tu cita en *${negocio.nombre}*.\n\n` +
        `• *Folio:* ${cita.folio}\n` +
        `• *Servicio:* ${cita.servicio_nombre}\n` +
        `• *Fecha:* ${cita.fecha} a las *${cita.hora_inicio} hrs*\n` +
        `• *Dirección:* ${negocio.direccion || 'Consulta nuestra ubicación en el enlace'}\n\n` +
        `¡Te esperamos puntual!`
      );
    }

    return (
      `¡Hola *${cita.cliente_nombre}*! ✅ Tu cita en *${negocio.nombre}* ha quedado confirmada automáticamente.\n\n` +
      `• *Folio:* ${cita.folio}\n` +
      `• *Servicio:* ${cita.servicio_nombre}\n` +
      `• *Fecha:* ${cita.fecha}\n` +
      `• *Horario:* ${cita.hora_inicio} - ${cita.hora_fin} hrs\n` +
      `• *Total en local:* $${Number(cita.servicio_precio || 0).toFixed(2)} MXN\n` +
      `• *Dirección:* ${negocio.direccion || 'Veracruz, Ver.'}\n\n` +
      `Si necesitas hacer algún cambio, contáctanos por este medio. ¡Gracias por tu preferencia!`
    );
  }

  async sendAutoMessage({ db, negocio, cita, tipo, baseUrl }) {
    const activeDb = db || this.dbRef;
    const mensaje = this.buildMessage({ negocio, cita, tipo, baseUrl });
    const chatId = this.formatChatId(cita.cliente_whatsapp);
    const displayPhone = this.formatDisplayPhone(cita.cliente_whatsapp);

    let estadoEnvio = 'Enviado Automáticamente (Bot Activo)';

    if (this.client && this.status === 'connected') {
      try {
        await this.client.sendMessage(chatId, mensaje);
        estadoEnvio = 'Enviado por WhatsApp Web Bot';
      } catch (err) {
        estadoEnvio = 'En cola automática (Error de red WA)';
        console.error('[WhatsApp Chatbot] Error al enviar mensaje:', err.message);
      }
    } else {
      estadoEnvio = 'Procesado por Chatbot (Pendiente vincular QR)';
    }

    if (activeDb) {
      activeDb.runSql(
        `INSERT INTO mensajes_whatsapp (negocio_id, cita_id, telefono_destino, cliente_nombre, tipo, mensaje, estado_envio)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [negocio.id, cita.id || null, displayPhone, cita.cliente_nombre, tipo, mensaje, estadoEnvio]
      );
    }

    console.log(`[WhatsApp Chatbot -> ${displayPhone}] [${tipo.toUpperCase()}] ${estadoEnvio}`);
    return {
      telefono_destino: displayPhone,
      tipo,
      mensaje,
      estado_envio: estadoEnvio
    };
  }
}

module.exports = new WhatsAppChatbotService();