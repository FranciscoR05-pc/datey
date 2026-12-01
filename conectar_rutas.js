const fs = require('fs');
const path = require('path');

const serverPath = path.join(__dirname, 'server.js');
if (!fs.existsSync(serverPath)) {
  console.error('No se encontró server.js en esta carpeta.');
  process.exit(1);
}

const original = fs.readFileSync(serverPath, 'utf8');
fs.writeFileSync(serverPath + '.bak', original, 'utf8');

let contenido = original;

// 1. Asegurar require de inteligenciaRouter arriba
const reqLine = "const inteligenciaRouter = require('./routes/inteligencia');";
if (!contenido.includes("require('./routes/inteligencia')")) {
  contenido = reqLine + '\n' + contenido;
}

// 2. Quitar app.use(inteligenciaRouter) si quedó al final (después de las rutas)
contenido = contenido.replace(/^\s*app\.use\(\s*inteligenciaRouter\s*\)\s*;?\s*$/gm, '');

// 3. Insertar app.use(inteligenciaRouter) justo después de app.use(session(...)) o de const app = express()
const lineaUse = "app.use(inteligenciaRouter);";
if (/app\.use\(\s*session\s*\([\s\S]*?\)\s*\)\s*;/.test(contenido)) {
  contenido = contenido.replace(/(app\.use\(\s*session\s*\([\s\S]*?\)\s*\)\s*;)/, '$1\n' + lineaUse);
} else if (/const\s+app\s*=\s*express\(\s*\)\s*;/.test(contenido)) {
  contenido = contenido.replace(/(const\s+app\s*=\s*express\(\s*\)\s*;)/, '$1\n' + lineaUse);
} else {
  contenido = lineaUse + '\n' + contenido;
}

fs.writeFileSync(serverPath, contenido, 'utf8');
console.log('✓ server.js actualizado correctamente (respaldo guardado en server.js.bak).');
console.log('✓ Ahora ejecuta: npm start');
