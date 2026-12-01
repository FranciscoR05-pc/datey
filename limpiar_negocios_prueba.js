const fs = require('fs');
const path = require('path');

function buscarSqlite(dir, nivel = 0) {
  if (nivel > 3 || !fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.sqlite')) {
      return path.join(dir, e.name);
    }
  }
  for (const e of entries) {
    if (e.isDirectory() && e.name !== 'node_modules' && !e.name.startsWith('.')) {
      const encontrado = buscarSqlite(path.join(dir, e.name), nivel + 1);
      if (encontrado) return encontrado;
    }
  }
  return null;
}

const dbPath = buscarSqlite(process.cwd());
if (!dbPath) {
  console.error('❌ No se encontró ningún archivo .sqlite dentro de:', process.cwd());
  process.exit(1);
}

console.log('✓ Base de datos encontrada en:', dbPath);
fs.copyFileSync(dbPath, `${dbPath}.bak_limpieza`);

(async () => {
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs();
  const db = new SQL.Database(fs.readFileSync(dbPath));

  const stmt = db.prepare('SELECT id, nombre, slug FROM negocios');
  const negocios = [];
  while (stmt.step()) negocios.push(stmt.getAsObject());
  stmt.free();

  console.log('Negocios encontrados antes de limpiar:', negocios);

  const predefinidos = ['barberia-el-clasico', 'urban-cutz'];
  const idsABorrar = negocios
    .filter(n => !predefinidos.includes(n.slug))
    .map(n => n.id);

  if (idsABorrar.length === 0) {
    console.log('ℹ️ No se encontraron registros con ese nombre en la base de datos.');
    return;
  }

  for (const id of idsABorrar) {
    db.run('DELETE FROM mensajes_whatsapp WHERE negocio_id = ?', [id]);
    db.run('DELETE FROM citas WHERE negocio_id = ?', [id]);
    db.run('DELETE FROM bloqueos_horarios WHERE negocio_id = ?', [id]);
    db.run('DELETE FROM horarios_semanales WHERE negocio_id = ?', [id]);
    db.run('DELETE FROM servicios WHERE negocio_id = ?', [id]);
    db.run('DELETE FROM sesiones WHERE negocio_id = ?', [id]);
    db.run('DELETE FROM negocios WHERE id = ?', [id]);
    console.log(`✓ Eliminado negocio ID ${id} y todos sus registros asociados.`);
  }

  fs.writeFileSync(dbPath, Buffer.from(db.export()));
  console.log('\n✓ Base de datos limpia y guardada. Ahora inicia el servidor con: npm start');
})();
