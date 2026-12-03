const express = require('express');
const router = express.Router();
const { esperarAdaptadorDb } = require('../database/ml_migration');
const { obtenerDatasetSucursal, obtenerPanelInteligencia, generarCsvColab } = require('../services/analytics_ml');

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

function esPlanPro(planStr) {
  return String(planStr || '').toLowerCase().includes('pro');
}

async function resolverNegocioAutenticado(req) {
  const adapter = await esperarAdaptadorDb();

  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const cookies = parseCookies(req);
  const token = bearerToken || cookies.datey_session;

  if (token) {
    const sesion = adapter.queryOne('SELECT negocio_id FROM sesiones WHERE token = ?', [token]);
    if (sesion && sesion.negocio_id) {
      const neg = adapter.queryOne('SELECT * FROM negocios WHERE id = ?', [sesion.negocio_id]);
      if (neg) return neg;
    }
  }

  if (req.session && (req.session.negocioId || req.session.negocio_id)) {
    const id = req.session.negocioId || req.session.negocio_id;
    const neg = adapter.queryOne('SELECT * FROM negocios WHERE id = ?', [id]);
    if (neg) return neg;
  }

  return null;
}

// ============================================================================
// ENDPOINTS API DE CIENCIA DE DATOS Y ML (SOLO PLAN PRO)
// ============================================================================
router.get('/api/inteligencia/resumen', async (req, res) => {
  try {
    const negocio = await resolverNegocioAutenticado(req);
    if (!negocio) {
      return res.status(401).json({ error: 'Sesión no válida. Inicia sesión como administrador.' });
    }
    if (!esPlanPro(negocio.plan)) {
      return res.status(403).json({
        error: 'El módulo de Análisis de Datos y Machine Learning es exclusivo del Plan Pro.',
        requiere_plan_pro: true,
        plan_actual: negocio.plan || 'Plan Básico'
      });
    }
    const data = await obtenerPanelInteligencia(negocio.id);
    res.json({ negocio: { id: negocio.id, nombre: negocio.nombre, slug: negocio.slug, plan: negocio.plan }, ...data });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/api/inteligencia/dataset.csv', async (req, res) => {
  try {
    const negocio = await resolverNegocioAutenticado(req);
    if (!negocio) {
      return res.status(401).send('Sesión no válida. Inicia sesión en /acceso-admin');
    }
    if (!esPlanPro(negocio.plan)) {
      return res.status(403).send('Acceso denegado: la exportación de datasets requiere Datey Plan Pro.');
    }
    const dataset = await obtenerDatasetSucursal(negocio.id);
    const csv = generarCsvColab(dataset);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="dataset_datey_${negocio.slug}.csv"`);
    res.send(csv);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

// ============================================================================
// VISTA WEB DE ANÁLISIS DE DATOS Y MACHINE LEARNING (PROTEGIDA POR PLAN PRO)
// ============================================================================
router.get('/admin/inteligencia', async (req, res) => {
  try {
    const negocio = await resolverNegocioAutenticado(req);
    if (!negocio) {
      return res.redirect('/acceso-admin');
    }

    if (!esPlanPro(negocio.plan)) {
      return res.status(403).send(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Función Exclusiva Plan Pro · DATEY!</title>
  <link rel="icon" type="image/png" href="/img/logo-datey.png?v=2" />
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-950 text-slate-100 min-h-screen flex items-center justify-center p-4">
  <div class="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center shadow-2xl">
    <div class="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center mx-auto mb-4 text-2xl">
      🔒
    </div>
    <span class="inline-block px-3 py-1 rounded-full text-xs font-bold uppercase tracking-wider bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 mb-3">
      Exclusivo Datey Plan Pro
    </span>
    <h1 class="text-2xl font-extrabold text-white">Análisis de Datos &amp; Machine Learning</h1>
    <p class="text-slate-400 text-sm mt-3 leading-relaxed">
      La sucursal <strong class="text-white">${negocio.nombre}</strong> cuenta actualmente con <strong class="text-amber-300">${negocio.plan || 'Plan Básico'}</strong>.
      Actualiza a <strong class="text-emerald-400">Plan Pro</strong> para desbloquear pronósticos de demanda, predictor de inasistencias (No-Show) y segmentación inteligente de clientes.
    </p>
    <div class="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
      <a href="/admin.html" class="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold transition">
        ← Volver al Panel Administrativo
      </a>
    </div>
  </div>
</body>
</html>`);
    }

    const panel = await obtenerPanelInteligencia(negocio.id);
    const payloadJson = JSON.stringify(panel);
    const diag = panel.noShowML.diagnosticoGeneralizacion;
    const aud = panel.cienciaDatos.auditoriaLimpieza || {};

    res.send(`<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Datey Intelligence · Ciencia de Datos &amp; ML (${negocio.nombre})</title>
  <link rel="icon" type="image/png" href="/img/logo-datey.png?v=2" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
</head>
<body class="bg-slate-950 text-slate-100 min-h-screen">
  <div class="max-w-7xl mx-auto px-4 py-8">
    <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-slate-800 pb-6 mb-8">
      <div>
        <div class="mb-3 flex items-center gap-3">
          <a href="/" title="Ir a la pantalla principal" class="inline-flex items-center gap-2.5 group text-white no-underline">
            <span class="w-8 h-8 rounded-xl p-1 bg-white flex items-center justify-center shadow-sm ring-1 ring-white/20 group-hover:scale-105 transition-transform shrink-0">
              <img src="/img/logo-datey.png?v=2" alt="Logo Datey" class="w-full h-full object-contain" />
            </span>
            <span class="font-extrabold text-base tracking-tight text-white">DATEY<span style="color:#81bf3a;">!</span></span>
          </a>
          <span class="text-[11px] px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-bold">
            ${negocio.plan}
          </span>
        </div>
        <span class="text-xs font-semibold uppercase tracking-wider text-indigo-400">Datey Data Science &amp; Machine Learning</span>
        <h1 class="text-2xl md:text-3xl font-bold mt-1">${negocio.nombre} — Analítica Predictiva</h1>
        <p class="text-slate-400 text-sm mt-1">Pipeline completo: Limpieza, Transformación Z-Score, Regularización L2, Ajuste de Hiperparámetros y Clustering.</p>
      </div>
      <div class="flex flex-wrap gap-3">
        <a href="/api/inteligencia/dataset.csv" class="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold">
          Descargar Dataset CSV (Google Colab)
        </a>
        <a href="/" target="_blank" rel="noopener" class="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm font-medium">
          Portal Público
        </a>
        <a href="/admin.html" class="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold">
          ← Volver al Panel Admin
        </a>
      </div>
    </div>

    <!-- KPIs Principales -->
    <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-4">
        <p class="text-xs text-slate-400">Total Citas Analizadas</p>
        <p class="text-2xl font-bold mt-1">${panel.cienciaDatos.resumen.total}</p>
        <p class="text-xs text-emerald-400 mt-1">${panel.cienciaDatos.resumen.atendidas} atendidas</p>
      </div>
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-4">
        <p class="text-xs text-slate-400">Tasa de Inasistencia / Cancelación</p>
        <p class="text-2xl font-bold text-rose-400 mt-1">${panel.cienciaDatos.resumen.tasaPerdida}%</p>
        <p class="text-xs text-slate-400 mt-1">${panel.cienciaDatos.resumen.noAsistio} no-show · ${panel.cienciaDatos.resumen.canceladas} canceladas</p>
      </div>
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-4">
        <p class="text-xs text-slate-400">Retención / Recurrencia</p>
        <p class="text-2xl font-bold text-indigo-400 mt-1">${panel.cienciaDatos.resumen.tasaRecurrencia}%</p>
        <p class="text-xs text-slate-400 mt-1">${panel.cienciaDatos.resumen.recurrentes} de ${panel.cienciaDatos.resumen.totalClientes} clientes regresan</p>
      </div>
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-4">
        <p class="text-xs text-slate-400">Muestras Entrenamiento ML</p>
        <p class="text-2xl font-bold text-amber-400 mt-1">${panel.noShowML.muestras_entrenamiento}</p>
        <p class="text-xs text-slate-400 mt-1">Preprocesamiento: ${aud.escalado || 'Z-Score'}</p>
      </div>
    </div>

    <!-- Pipeline de Preprocesamiento y Limpieza (Unidad 2) -->
    <div class="bg-slate-900/80 border border-slate-800 rounded-xl p-4 mb-8 flex flex-wrap items-center justify-between gap-4 text-xs">
      <div class="flex items-center gap-2">
        <span class="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-bold">PREPROCESAMIENTO &amp; TRANSFORMACIÓN</span>
        <span class="text-slate-300">Registros depurados: <strong>${aud.registros_limpios || panel.cienciaDatos.resumen.total}</strong> · Duplicados eliminados: <strong>${aud.duplicados_eliminados || 0}</strong> · Anomalías imputadas: <strong>${aud.anomalias_imputadas || 0}</strong></span>
      </div>
      <span class="text-emerald-400 font-mono">Normalización: Z-Score (μ=0, σ=1) sin Data Leakage</span>
    </div>

    <!-- Hallazgos Automáticos -->
    <div class="bg-indigo-950/40 border border-indigo-800/60 rounded-xl p-5 mb-8">
      <h2 class="text-sm font-bold uppercase tracking-wider text-indigo-300 mb-3">Hallazgos Automáticos (Ciencia de Datos)</h2>
      <ul class="grid md:grid-cols-2 gap-2 text-sm text-slate-200">
        ${panel.cienciaDatos.insights.map(ins => `<li class="flex items-start gap-2"><span class="text-indigo-400">•</span><span>${ins}</span></li>`).join('')}
      </ul>
    </div>

    <!-- Gráficas de Demanda -->
    <div class="grid md:grid-cols-2 gap-6 mb-8">
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
        <h3 class="font-semibold mb-1">Demanda Histórica por Día de Semana</h3>
        <p class="text-xs text-slate-400 mb-4">Distribución acumulada de reservaciones</p>
        <canvas id="chartDemanda" height="140"></canvas>
      </div>
      <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
        <h3 class="font-semibold mb-1">Pronóstico de Demanda (Próximos 7 Días)</h3>
        <p class="text-xs text-slate-400 mb-4">${panel.demandaML.algoritmo}</p>
        <canvas id="chartPronostico" height="140"></canvas>
      </div>
    </div>

    <!-- Diagnóstico de Generalización: Subajuste vs. Sobreajuste y Grid Search -->
    ${diag ? `
    <div class="bg-slate-900 border border-slate-800 rounded-xl p-5 mb-8">
      <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-2 mb-4">
        <div>
          <span class="text-[11px] font-bold uppercase tracking-wider text-emerald-400">Validación &amp; Regularización L2</span>
          <h3 class="font-semibold text-lg">Diagnóstico de Subajuste, Sobreajuste y Ajuste de Hiperparámetros</h3>
          <p class="text-xs text-slate-400">Partición ${diag.split} · Mejor configuración: λ = ${diag.mejoresHiperparametros.regularizacion_L2_lambda}, α = ${diag.mejoresHiperparametros.tasa_aprendizaje_alpha}</p>
        </div>
        <div class="flex gap-2 text-xs">
          <span class="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800">Accuracy Test: <strong class="text-emerald-400">${diag.metricasTest.accuracy}%</strong></span>
          <span class="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800">F1-Score: <strong class="text-indigo-400">${diag.metricasTest.f1}%</strong></span>
        </div>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm text-left">
          <thead class="text-xs uppercase text-slate-400 border-b border-slate-800">
            <tr>
              <th class="py-2 px-3">Regimen / Modelo</th>
              <th class="py-2 px-3">Hiperparámetros</th>
              <th class="py-2 px-3">Accuracy Train</th>
              <th class="py-2 px-3">Accuracy Test</th>
              <th class="py-2 px-3">Brecha (Train-Test)</th>
              <th class="py-2 px-3">Diagnóstico Técnico</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${diag.comparativa.map((row, idx) => {
              const isBest = idx === 2;
              return `<tr class="${isBest ? 'bg-emerald-950/25' : ''}">
                <td class="py-2.5 px-3 font-semibold ${isBest ? 'text-emerald-300' : 'text-slate-200'}">${row.modelo}</td>
                <td class="py-2.5 px-3 font-mono text-xs text-slate-300">${row.config}</td>
                <td class="py-2.5 px-3">${row.train_acc}%</td>
                <td class="py-2.5 px-3 font-bold">${row.test_acc}%</td>
                <td class="py-2.5 px-3">${row.brecha}%</td>
                <td class="py-2.5 px-3 text-xs text-slate-300">${row.diagnostico}</td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
    ` : ''}

    <!-- Predictor de Inasistencias -->
    <div class="bg-slate-900 border border-slate-800 rounded-xl p-5 mb-8">
      <div class="flex flex-col md:flex-row md:items-center md:justify-between mb-4">
        <div>
          <h3 class="font-semibold text-lg">Predictor de Inasistencias (No-Show Predictor)</h3>
          <p class="text-xs text-slate-400">${panel.noShowML.algoritmo}</p>
        </div>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm text-left">
          <thead class="text-xs uppercase text-slate-400 border-b border-slate-800">
            <tr>
              <th class="py-2 px-3">Folio</th>
              <th class="py-2 px-3">Cliente</th>
              <th class="py-2 px-3">Cita</th>
              <th class="py-2 px-3">Anticipación</th>
              <th class="py-2 px-3">Recordatorio</th>
              <th class="py-2 px-3">Riesgo No-Show</th>
              <th class="py-2 px-3">Acción Recomendada</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${panel.noShowML.predicciones.map(p => {
              const badge = p.nivel_riesgo === 'Alto'
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : (p.nivel_riesgo === 'Medio' ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40');
              return `<tr>
                <td class="py-2.5 px-3 font-mono text-xs">${p.folio}</td>
                <td class="py-2.5 px-3 font-medium">${p.cliente}</td>
                <td class="py-2.5 px-3 text-slate-300">${p.fecha} · ${p.hora}</td>
                <td class="py-2.5 px-3">${p.anticipacion_dias} días</td>
                <td class="py-2.5 px-3">${p.recordatorio}</td>
                <td class="py-2.5 px-3"><span class="px-2.5 py-0.5 rounded-full text-xs border ${badge}">${p.nivel_riesgo} (${p.probabilidad_pct}%)</span></td>
                <td class="py-2.5 px-3 text-xs text-slate-300">${p.accion_sugerida}</td>
              </tr>`;
            }).join('') || '<tr><td colspan="7" class="py-4 text-center text-slate-500">No hay citas próximas pendientes de evaluar.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <!-- Segmentación RFM / K-Means -->
    <div class="bg-slate-900 border border-slate-800 rounded-xl p-5">
      <div class="flex flex-col md:flex-row md:items-center md:justify-between mb-4">
        <div>
          <h3 class="font-semibold text-lg mb-1">Segmentación de Clientes (RFM / K-Means)</h3>
          <p class="text-xs text-slate-400">${panel.segmentacionML.algoritmo}</p>
        </div>
        <span class="px-3 py-1 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-xs text-indigo-300 font-semibold">
          Coeficiente de Silueta (Silhouette Score): ${panel.segmentacionML.silhouetteScore}
        </span>
      </div>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
        ${Object.entries(panel.segmentacionML.resumenClusters).map(([k, v]) => `
          <div class="bg-slate-950 border border-slate-800 rounded-lg p-3">
            <p class="text-xs text-slate-400">${k}</p>
            <p class="text-xl font-bold mt-1">${v} clientes</p>
          </div>
        `).join('')}
      </div>
      <div class="overflow-x-auto">
        <table class="w-full text-sm text-left">
          <thead class="text-xs uppercase text-slate-400 border-b border-slate-800">
            <tr>
              <th class="py-2 px-3">Cliente</th>
              <th class="py-2 px-3">WhatsApp</th>
              <th class="py-2 px-3">Visitas (Frecuencia)</th>
              <th class="py-2 px-3">Última Visita (Recencia)</th>
              <th class="py-2 px-3">Gasto Acumulado</th>
              <th class="py-2 px-3">Clúster Asignado</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-800">
            ${panel.segmentacionML.clientes.map(c => `
              <tr>
                <td class="py-2 px-3 font-medium">${c.nombre}</td>
                <td class="py-2 px-3 text-slate-400">${c.whatsapp}</td>
                <td class="py-2 px-3">${c.frecuencia} citas</td>
                <td class="py-2 px-3">Hace ${c.recencia_dias} días</td>
                <td class="py-2 px-3">$${c.gasto.toFixed(2)} MXN</td>
                <td class="py-2 px-3 font-semibold text-indigo-300">${c.cluster}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    const panelData = ${payloadJson};
    new Chart(document.getElementById('chartDemanda'), {
      type: 'bar',
      data: {
        labels: panelData.cienciaDatos.porDia.map(d => d.dia),
        datasets: [{
          label: 'Citas históricas',
          data: panelData.cienciaDatos.porDia.map(d => d.citas),
          backgroundColor: '#6366f1',
          borderRadius: 6
        }]
      },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
    });

    new Chart(document.getElementById('chartPronostico'), {
      type: 'line',
      data: {
        labels: panelData.demandaML.proyeccion.map(p => p.dia + ' (' + p.fecha.slice(5) + ')'),
        datasets: [{
          label: 'Citas estimadas',
          data: panelData.demandaML.proyeccion.map(p => p.estimado),
          borderColor: '#10b981',
          backgroundColor: 'rgba(16, 185, 129, 0.15)',
          fill: true,
          tension: 0.35
        }]
      },
      options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true } } }
    });
  </script>
</body>
</html>`);
  } catch (err) {
    res.status(500).send('Error al generar panel de inteligencia: ' + err.message);
  }
});

// == DATEY_SUSCRIPCION_PRO_START ==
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

module.exports = router;
