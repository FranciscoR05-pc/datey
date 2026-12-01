const fs = require('fs');
const path = require('path');

let ROOT_DIR = process.cwd();
if (!fs.existsSync(path.join(ROOT_DIR, 'server.js')) && fs.existsSync(path.join(ROOT_DIR, 'datey-saas-barberias', 'server.js'))) {
  ROOT_DIR = path.join(ROOT_DIR, 'datey-saas-barberias');
}

const serverPath = path.join(ROOT_DIR, 'server.js');
if (!fs.existsSync(serverPath)) {
  console.error('❌ No se encontró server.js. Ejecuta este script dentro de la carpeta "datey-saas-barberias".');
  process.exit(1);
}

let serverJs = fs.readFileSync(serverPath, 'utf8');
fs.writeFileSync(`${serverPath}.bak_plan`, serverJs, 'utf8');

// Cambiar el plan inicial al registrar un nuevo negocio de Plan Pro a Plan Básico
const patron = /'Plan Pro \(\$199 MXN\/mes\)'/g;
if (patron.test(serverJs)) {
  serverJs = serverJs.replace(patron, "'Plan Básico (Gratis)'");
  fs.writeFileSync(serverPath, serverJs, 'utf8');
  console.log("✓ server.js actualizado: las cuentas nuevas ahora inician en 'Plan Básico (Gratis)'.");
} else {
  console.log('ℹ️ server.js ya estaba actualizado o no contenía Plan Pro fijo en el registro.');
}

// Opcional: si se pasa --reset-fran, pasa la cuenta fran2942 a Plan Básico para probar de inmediato
if (process.argv.includes('--reset-fran')) {
  (async () => {
    try {
      const { esperarAdaptadorDb } = require(path.join(ROOT_DIR, 'database', 'ml_migration'));
      const adapter = await esperarAdaptadorDb();
      adapter.runSql("UPDATE negocios SET plan = 'Plan Básico (Gratis)' WHERE usuario = 'fran2942'");
      if (typeof adapter.save === 'function') adapter.save();
      console.log("✓ Cuenta 'fran2942' cambiada a 'Plan Básico (Gratis)' para que puedas probar la suscripción.");
    } catch (e) {
      console.error('Aviso al actualizar fran2942:', e.message);
    }
  })();
}
