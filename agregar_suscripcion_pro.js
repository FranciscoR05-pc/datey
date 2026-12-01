const fs = require('fs');
const path = require('path');

let ROOT_DIR = process.cwd();
if (!fs.existsSync(path.join(ROOT_DIR, 'public')) && fs.existsSync(path.join(ROOT_DIR, 'datey-saas-barberias', 'public'))) {
  ROOT_DIR = path.join(ROOT_DIR, 'datey-saas-barberias');
}

const adminHtmlPath = path.join(ROOT_DIR, 'public', 'admin.html');
const intelRoutePath = path.join(ROOT_DIR, 'routes', 'inteligencia.js');

if (!fs.existsSync(adminHtmlPath) || !fs.existsSync(intelRoutePath)) {
  console.error('❌ No se encontró public/admin.html o routes/inteligencia.js. Ejecuta este script en la carpeta raíz de tu proyecto.');
  process.exit(1);
}

// ============================================================================
// 1. AGREGAR ENDPOINT POST /api/admin/suscribir-pro EN routes/inteligencia.js
// ============================================================================
let intelJs = fs.readFileSync(intelRoutePath, 'utf8');
fs.writeFileSync(`${intelRoutePath}.bak2`, intelJs, 'utf8');

// Limpiar si ya existía una versión anterior del endpoint
intelJs = intelJs.replace(/\/\/ == DATEY_SUSCRIPCION_PRO_START ==[\s\S]*?\/\/ == DATEY_SUSCRIPCION_PRO_END ==\s*/g, '');

const endpointSuscripcion = `// == DATEY_SUSCRIPCION_PRO_START ==
router.post('/api/admin/suscribir-pro', async (req, res) => {
  try {
    const negocio = await resolverNegocioAutenticado(req);
    if (!negocio) {
      return res.status(401).json({ error: 'Sesión no válida.' });
    }
    const adapter = await esperarAdaptadorDb();
    const nuevoPlan = 'Plan Pro ($199 MXN/mes)';
    adapter.runSql('UPDATE negocios SET plan = ? WHERE id = ?', [nuevoPlan, negocio.id]);
    if (typeof adapter.save === 'function') adapter.save();

    res.json({
      ok: true,
      mensaje: '¡Suscripción activada! Tu sucursal ahora cuenta con Datey Plan Pro.',
      plan: nuevoPlan
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// == DATEY_SUSCRIPCION_PRO_END ==
`;

if (intelJs.includes('module.exports = router;')) {
  intelJs = intelJs.replace('module.exports = router;', `${endpointSuscripcion}\nmodule.exports = router;`);
} else {
  intelJs += `\n${endpointSuscripcion}`;
}

fs.writeFileSync(intelRoutePath, intelJs, 'utf8');
console.log('✓ Endpoint POST /api/admin/suscribir-pro agregado en routes/inteligencia.js');

// ============================================================================
// 2. ACTUALIZAR INTERFAZ DE SUSCRIPCIÓN SIMULADA EN public/admin.html
// ============================================================================
let adminHtml = fs.readFileSync(adminHtmlPath, 'utf8');
fs.writeFileSync(`${adminHtmlPath}.bak2`, adminHtml, 'utf8');

adminHtml = adminHtml.replace(/<!-- DATEY_PRO_ANALYTICS_START -->[\s\S]*?<!-- DATEY_PRO_ANALYTICS_END -->\s*/g, '');

const nuevoWidgetPro = `<!-- DATEY_PRO_ANALYTICS_START -->
<div id="datey-pro-modal" class="hidden fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
  <div class="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl relative overflow-hidden">
    <div class="text-center">
      <div class="w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center mx-auto mb-3 text-xl">
        🚀
      </div>
      <span class="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 mb-2">
        Datey Plan Pro · $199 MXN/mes
      </span>
      <h3 class="text-xl font-extrabold text-white">Desbloquea Análisis de Datos &amp; ML</h3>
      <p id="datey-pro-modal-msg" class="text-slate-400 text-xs mt-1.5 leading-relaxed">
        Activa el Plan Pro en tu sucursal para acceder al panel predictivo con Inteligencia Artificial.
      </p>
    </div>

    <div class="mt-4 bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 text-left space-y-2 text-xs text-slate-300">
      <div class="flex items-center gap-2"><span class="text-emerald-400 font-bold">✓</span><span>Predictor de inasistencias (No-Show) por cita</span></div>
      <div class="flex items-center gap-2"><span class="text-emerald-400 font-bold">✓</span><span>Pronóstico de demanda semanal con Machine Learning</span></div>
      <div class="flex items-center gap-2"><span class="text-emerald-400 font-bold">✓</span><span>Segmentación automática de clientes (RFM / K-Means)</span></div>
      <div class="flex items-center gap-2"><span class="text-emerald-400 font-bold">✓</span><span>Exportación de dataset CSV listo para Google Colab</span></div>
    </div>

    <div class="mt-4 bg-slate-950/60 border border-slate-800/80 rounded-xl p-3 flex items-center justify-between text-xs">
      <div class="text-left">
        <p class="text-slate-400 text-[11px]">Método de pago demo</p>
        <p class="text-slate-200 font-semibold">💳 •••• 4242 · Activación inmediata</p>
      </div>
      <span class="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-bold text-[11px]">$199/mes</span>
    </div>

    <p id="datey-pro-feedback" class="hidden mt-3 text-xs font-semibold text-emerald-400 text-center"></p>

    <div class="mt-5 flex flex-col sm:flex-row gap-2.5">
      <button type="button" onclick="document.getElementById('datey-pro-modal').classList.add('hidden')" class="w-full sm:w-1/3 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition">
        Cancelar
      </button>
      <button type="button" id="datey-btn-confirmar-pro" onclick="window.dateyActivarPlanPro()" class="w-full sm:w-2/3 px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-extrabold shadow-lg transition cursor-pointer">
        ⚡ Suscribirme y Activar Pro
      </button>
    </div>
  </div>
</div>

<script>
(function() {
  let tienePlanPro = false;
  let planActualTexto = 'Plan Básico';

  function actualizarBadgeTarjetaSidebar(nuevoPlanTexto) {
    const nodos = Array.from(document.querySelectorAll('span, div, p'));
    const badgePlan = nodos.find(el =>
      el.children.length === 0 &&
      (el.textContent || '').toLowerCase().includes('plan ') &&
      el.id !== 'datey-sidebar-analytics-badge'
    );
    if (badgePlan) {
      badgePlan.textContent = 'Plan Pro - Activo';
      badgePlan.className = 'inline-block mt-2 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
    }
    const btnUpgrade = document.getElementById('datey-sidebar-upgrade-btn');
    if (btnUpgrade) btnUpgrade.remove();
  }

  function actualizarEstadoBoton(esPro, nombrePlan) {
    tienePlanPro = Boolean(esPro);
    if (nombrePlan) planActualTexto = nombrePlan;

    const btn = document.getElementById('datey-sidebar-analytics-btn');
    const badge = document.getElementById('datey-sidebar-analytics-badge');
    const iconLock = document.getElementById('datey-sidebar-analytics-lock');
    if (!btn || !badge) return;

    if (tienePlanPro) {
      btn.href = '/admin/inteligencia';
      btn.title = 'Abrir panel de Análisis de Datos y Machine Learning';
      btn.classList.remove('opacity-75');
      badge.textContent = 'PRO';
      badge.className = 'ml-auto px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
      if (iconLock) iconLock.classList.add('hidden');
    } else {
      btn.href = '#suscribir-pro';
      btn.title = 'Haz clic para pasarte a Plan Pro';
      btn.classList.add('opacity-75');
      badge.textContent = 'PRO';
      badge.className = 'ml-auto px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500/20 text-amber-300 border border-amber-500/30';
      if (iconLock) iconLock.classList.remove('hidden');

      // Mostrar botón compacto "Pasarme a Pro" debajo del badge del plan en el sidebar
      if (!document.getElementById('datey-sidebar-upgrade-btn')) {
        const nodos = Array.from(document.querySelectorAll('span, div, p'));
        const badgePlan = nodos.find(el =>
          el.children.length === 0 &&
          (el.textContent || '').toLowerCase().includes('plan ') &&
          el.id !== 'datey-sidebar-analytics-badge'
        );
        if (badgePlan && badgePlan.parentElement) {
          const upBtn = document.createElement('button');
          upBtn.id = 'datey-sidebar-upgrade-btn';
          upBtn.type = 'button';
          upBtn.textContent = '⚡ Pasarme a Plan Pro';
          upBtn.className = 'mt-2 w-full px-2.5 py-1.5 rounded-lg bg-gradient-to-r from-amber-500/20 to-indigo-500/20 hover:from-amber-500/30 hover:to-indigo-500/30 border border-amber-400/40 text-amber-200 text-[11px] font-bold transition cursor-pointer';
          upBtn.onclick = () => document.getElementById('datey-pro-modal').classList.remove('hidden');
          badgePlan.parentElement.appendChild(upBtn);
        }
      }
    }
  }

  window.dateyActivarPlanPro = async function() {
    const btnConfirmar = document.getElementById('datey-btn-confirmar-pro');
    const feedback = document.getElementById('datey-pro-feedback');
    if (btnConfirmar) {
      btnConfirmar.disabled = true;
      btnConfirmar.textContent = 'Activando Plan Pro...';
    }

    try {
      const resp = await fetch('/api/admin/suscribir-pro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || 'No se pudo activar el plan');
      }

      actualizarEstadoBoton(true, data.plan);
      actualizarBadgeTarjetaSidebar(data.plan);

      if (feedback) {
        feedback.textContent = '✓ ¡Listo! Tu cuenta ahora es Plan Pro. Redirigiendo a Análisis de Datos...';
        feedback.classList.remove('hidden');
      }

      setTimeout(() => {
        window.location.href = '/admin/inteligencia';
      }, 900);
    } catch (err) {
      if (btnConfirmar) {
        btnConfirmar.disabled = false;
        btnConfirmar.textContent = '⚡ Suscribirme y Activar Pro';
      }
      alert('Error al activar suscripción: ' + err.message);
    }
  };

  function montarBotonAnalisisSidebar() {
    if (document.getElementById('datey-sidebar-analytics-btn')) return;

    const candidatos = Array.from(document.querySelectorAll('aside button, aside a, nav button, nav a, button, a'));
    const refItem = candidatos.find(el => {
      const t = (el.textContent || '').trim();
      return t === 'Resumen e Ingresos' || t === 'Personalizar Página y QR' || t.includes('Resumen e Ingresos');
    });

    const link = document.createElement('a');
    link.id = 'datey-sidebar-analytics-btn';
    link.href = '/admin/inteligencia';
    link.innerHTML = \`
      <span class="truncate">Análisis de Datos &amp; ML</span>
      <span id="datey-sidebar-analytics-lock" class="hidden text-xs">🔒</span>
      <span id="datey-sidebar-analytics-badge" class="ml-auto px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">PRO</span>
    \`;

    if (refItem && refItem.parentElement) {
      const baseClasses = refItem.className
        .replace(/bg-indigo-600|bg-indigo-700|text-white|shadow-md|shadow-lg/g, '')
        .trim();
      link.className = \`\${baseClasses} flex items-center gap-2 text-slate-300 hover:bg-slate-800/80 hover:text-white transition cursor-pointer\`;
      refItem.insertAdjacentElement('afterend', link);
    } else {
      link.className = 'w-full flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white transition cursor-pointer';
      const sidebar = document.querySelector('aside, nav');
      if (sidebar) sidebar.appendChild(link);
    }

    link.addEventListener('click', function(e) {
      if (!tienePlanPro) {
        e.preventDefault();
        const modal = document.getElementById('datey-pro-modal');
        const msg = document.getElementById('datey-pro-modal-msg');
        if (msg) {
          msg.innerHTML = \`Tu sucursal tiene actualmente <strong>\${planActualTexto}</strong>. Suscríbete al <strong class="text-emerald-400">Plan Pro</strong> en 1 clic para desbloquear el panel predictivo.\`;
        }
        if (modal) modal.classList.remove('hidden');
      }
    });

    fetch('/api/admin/negocio', { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(biz => {
        if (biz && biz.plan !== undefined) {
          actualizarEstadoBoton(String(biz.plan).toLowerCase().includes('pro'), biz.plan);
        } else {
          const planBadge = Array.from(document.querySelectorAll('span, div')).find(el =>
            el.children.length === 0 && (el.textContent || '').toLowerCase().includes('plan ')
          );
          const txt = planBadge ? planBadge.textContent.trim() : '';
          actualizarEstadoBoton(txt.toLowerCase().includes('pro'), txt || 'Plan Básico');
        }
      })
      .catch(() => {
        const planBadge = Array.from(document.querySelectorAll('span, div')).find(el =>
          el.children.length === 0 && (el.textContent || '').toLowerCase().includes('plan ')
        );
        const txt = planBadge ? planBadge.textContent.trim() : '';
        actualizarEstadoBoton(txt.toLowerCase().includes('pro'), txt || 'Plan Básico');
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', montarBotonAnalisisSidebar);
  } else {
    montarBotonAnalisisSidebar();
  }
})();
</script>
<!-- DATEY_PRO_ANALYTICS_END -->`;

if (adminHtml.includes('</body>')) {
  adminHtml = adminHtml.replace('</body>', `${nuevoWidgetPro}\n</body>`);
} else {
  adminHtml += `\n${nuevoWidgetPro}`;
}

fs.writeFileSync(adminHtmlPath, adminHtml, 'utf8');
console.log('✓ Modal de suscripción rápida a Plan Pro integrado en public/admin.html');
console.log('\nListo. Reinicia el servidor (Ctrl + C y npm start) y recarga con Ctrl + Shift + R.');
