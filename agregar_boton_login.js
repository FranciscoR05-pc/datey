const fs = require('fs');
const path = require('path');

const TARGET_TEXT = 'Confirmación instantánea por WhatsApp';
const IGNORE_DIRS = new Set(['node_modules', '.git', '.vscode', 'routes', 'services', 'database']);
const VALID_EXTS = new Set(['.html', '.ejs', '.js', '.jsx', '.hbs', '.pug']);

const STYLE_BLOCK = `
<style id="datey-auth-nav-styles">
  .datey-nav-actions {
    display: inline-flex;
    align-items: center;
    gap: 14px;
  }
  .datey-wa-badge {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    border-radius: 9999px;
    background: rgba(16, 185, 129, 0.1);
    border: 1px solid rgba(16, 185, 129, 0.25);
    color: #a7f3d0;
    font-size: 12.5px;
    font-weight: 500;
    letter-spacing: 0.01em;
  }
  .datey-wa-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #10b981;
    box-shadow: 0 0 8px #10b981;
    flex-shrink: 0;
  }
  .datey-login-btn {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 8px 16px;
    border-radius: 10px;
    background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
    border: 1px solid rgba(96, 165, 250, 0.45);
    color: #ffffff !important;
    font-size: 13.5px;
    font-weight: 600;
    text-decoration: none !important;
    box-shadow: 0 4px 14px rgba(37, 99, 235, 0.32);
    transition: transform 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
    cursor: pointer;
    white-space: nowrap;
  }
  .datey-login-btn:hover {
    background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
    box-shadow: 0 6px 20px rgba(59, 130, 246, 0.48);
    transform: translateY(-1px);
  }
  .datey-login-btn:active {
    transform: translateY(0);
  }
  @media (max-width: 640px) {
    .datey-wa-badge {
      display: none;
    }
    .datey-login-btn {
      padding: 7px 13px;
      font-size: 13px;
    }
  }
</style>`;

const NAV_ACTIONS_HTML = `<div class="datey-nav-actions">
  <span class="datey-wa-badge">
    <span class="datey-wa-dot"></span>
    Confirmación instantánea por WhatsApp
  </span>
  <a href="/acceso-admin" class="datey-login-btn" title="Ir al inicio de sesión administrativo">
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
      <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
    </svg>
    <span>Iniciar sesión</span>
  </a>
</div>`;

function recorrer(dir, callback) {
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entrada.name === 'node_modules' || entrada.name === '.git') continue;
    const ruta = path.join(dir, entrada.name);
    if (entrada.isDirectory()) {
      recorrer(ruta, callback);
    } else {
      callback(ruta);
    }
  }
}

// 1. Restaurar cualquier archivo que haya sido modificado por el script anterior
recorrer(process.cwd(), (ruta) => {
  if (!ruta.endsWith('.bak')) return;
  const original = ruta.slice(0, -4);
  if (fs.existsSync(original)) {
    const actual = fs.readFileSync(original, 'utf8');
    if (actual.includes('datey-login-btn') || actual.includes('datey-auth-nav-styles')) {
      fs.copyFileSync(ruta, original);
      fs.unlinkSync(ruta);
      console.log(`↺ Restaurado: ${path.relative(process.cwd(), original)}`);
    }
  }
});

// 2. Aplicar el cambio SOLO en archivos que realmente tengan estructura HTML (</head>)
let modificados = 0;

recorrer(process.cwd(), (archivo) => {
  const rel = path.relative(process.cwd(), archivo);
  const carpetaRaiz = rel.split(path.sep)[0];
  if (IGNORE_DIRS.has(carpetaRaiz)) return;
  if (!VALID_EXTS.has(path.extname(archivo)) || archivo.endsWith('.bak')) return;

  let contenido = fs.readFileSync(archivo, 'utf8');
  if (!contenido.includes(TARGET_TEXT) || !contenido.includes('</head>')) return;
  if (contenido.includes('datey-login-btn')) return;

  fs.writeFileSync(`${archivo}.bak`, contenido, 'utf8');

  contenido = contenido.replace('</head>', `${STYLE_BLOCK}\n</head>`);

  const regexEtiqueta = /<(span|p|div)\b[^>]*>\s*Confirmación instantánea por WhatsApp\s*<\/\1>/i;
  if (regexEtiqueta.test(contenido)) {
    contenido = contenido.replace(regexEtiqueta, NAV_ACTIONS_HTML);
  } else {
    contenido = contenido.replace(TARGET_TEXT, NAV_ACTIONS_HTML);
  }

  fs.writeFileSync(archivo, contenido, 'utf8');
  console.log(`✓ Botón agregado correctamente en: ${rel}`);
  modificados++;
});

if (modificados === 0) {
  console.log('No se encontró archivo HTML con </head> y el texto objetivo.');
} else {
  console.log('✓ Listo. Ejecuta: npm start');
}