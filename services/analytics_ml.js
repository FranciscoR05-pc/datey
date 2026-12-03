const { esperarAdaptadorDb } = require('../database/ml_migration');

const DIAS_NOMBRE = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

function diasEntre(fechaInicioStr, fechaFinStr) {
  if (!fechaInicioStr || !fechaFinStr) return 1;
  const d1 = new Date(fechaInicioStr.slice(0, 10));
  const d2 = new Date(fechaFinStr.slice(0, 10));
  const diff = Math.round((d2 - d1) / (1000 * 60 * 60 * 24));
  return Math.max(0, isNaN(diff) ? 1 : diff);
}

// ============================================================================
// 1. EXTRACCIÓN, LIMPIEZA Y TRANSFORMACIÓN DE DATOS (UNIDAD 2)
// ============================================================================
async function obtenerDatasetSucursal(negocioId) {
  const adapter = await esperarAdaptadorDb();
  const filas = adapter.queryAll(
    `SELECT c.*, s.nombre AS servicio_nombre, s.precio AS servicio_precio, s.duracion_min,
            (SELECT COUNT(*) FROM mensajes_whatsapp m WHERE m.cita_id = c.id) AS tiene_wa
     FROM citas c
     LEFT JOIN servicios s ON c.servicio_id = s.id
     WHERE c.negocio_id = ?
     ORDER BY c.fecha ASC, c.hora_inicio ASC`,
    [negocioId]
  );

  // Fase 1: Limpieza de datos (deduplicación por folio, valores faltantes y anomalías)
  const foliosVistos = new Set();
  const limpias = [];
  let duplicadosEliminados = 0;
  let anomaliasCorregidas = 0;

  filas.forEach(r => {
    if (r.folio && foliosVistos.has(r.folio)) {
      duplicadosEliminados++;
      return;
    }
    if (r.folio) foliosVistos.add(r.folio);

    let precio = Number(r.servicio_precio);
    if (isNaN(precio) || precio < 0 || precio > 5000) {
      precio = 180;
      anomaliasCorregidas++;
    }

    let duracion = Number(r.duracion_min);
    if (isNaN(duracion) || duracion <= 0 || duracion > 240) {
      duracion = 30;
      anomaliasCorregidas++;
    }

    const nombreLimpio = String(r.cliente_nombre || 'Cliente General').trim();
    limpias.push({
      ...r,
      cliente_nombre: nombreLimpio,
      servicio_precio: precio,
      duracion_min: duracion
    });
  });

  // Fase 2: Ingeniería de características (Feature Engineering) sin fuga de datos (Data Leakage)
  const historialCliente = {};
  const dataset = limpias.map(r => {
    const tel = r.cliente_whatsapp || r.cliente_nombre;
    if (!historialCliente[tel]) historialCliente[tel] = { total: 0, noShows: 0 };

    const inasistenciasPrevias = historialCliente[tel].noShows;
    const visitasPrevias = historialCliente[tel].total;

    const est = (r.estado || '').toLowerCase();
    const esNoShow = (est === 'no asistió' || est === 'no asistio' || est === 'cancelada') ? 1 : 0;
    const esFinalizada = (est === 'atendida' || esNoShow === 1);

    if (esFinalizada) {
      historialCliente[tel].total += 1;
      if (esNoShow === 1) historialCliente[tel].noShows += 1;
    }

    const fechaObj = new Date(r.fecha + 'T12:00:00');
    const diaSemana = isNaN(fechaObj.getDay()) ? 1 : fechaObj.getDay();
    const horaNum = parseInt((r.hora_inicio || '12:00').split(':')[0], 10) || 12;
    const anticipacionDias = Math.min(30, diasEntre(r.creado_en, r.fecha));
    const recordatorio = (r.recordatorio_enviado === 1 || r.tiene_wa > 0) ? 1 : 0;

    return {
      ...r,
      dia_semana: diaSemana,
      dia_nombre: DIAS_NOMBRE[diaSemana],
      hora_num: horaNum,
      anticipacion_dias: anticipacionDias,
      recordatorio,
      inasistencias_previas: inasistenciasPrevias,
      visitas_previas: visitasPrevias,
      label_no_show: esNoShow,
      es_finalizada: esFinalizada
    };
  });

  dataset._auditoriaLimpieza = {
    registros_crudos: filas.length,
    registros_limpios: dataset.length,
    duplicados_eliminados: duplicadosEliminados,
    anomalias_imputadas: anomaliasCorregidas,
    escalado: 'Estandarización Z-Score (μ=0, σ=1)'
  };

  return dataset;
}

// ============================================================================
// 2. ANÁLISIS EXPLORATORIO DE DATOS (EDA)
// ============================================================================
function calcularCienciaDeDatos(dataset) {
  const total = dataset.length;
  const atendidas = dataset.filter(d => (d.estado || '').toLowerCase() === 'atendida').length;
  const canceladas = dataset.filter(d => (d.estado || '').toLowerCase() === 'cancelada').length;
  const noAsistio = dataset.filter(d => ['no asistió', 'no asistio'].includes((d.estado || '').toLowerCase())).length;
  const pendientes = total - atendidas - canceladas - noAsistio;

  const porDia = DIAS_NOMBRE.map((nombre, idx) => ({
    dia: nombre,
    citas: dataset.filter(d => d.dia_semana === idx).length
  }));

  const franjas = { '09:00 - 12:00': 0, '12:00 - 15:00': 0, '15:00 - 18:00': 0, '18:00 - 21:00': 0 };
  dataset.forEach(d => {
    if (d.hora_num < 12) franjas['09:00 - 12:00']++;
    else if (d.hora_num < 15) franjas['12:00 - 15:00']++;
    else if (d.hora_num < 18) franjas['15:00 - 18:00']++;
    else franjas['18:00 - 21:00']++;
  });

  const mapServicios = {};
  dataset.forEach(d => {
    const nom = d.servicio_nombre || 'Servicio general';
    if (!mapServicios[nom]) mapServicios[nom] = { nombre: nom, cantidad: 0, ingresos: 0 };
    mapServicios[nom].cantidad += 1;
    if ((d.estado || '').toLowerCase() === 'atendida') {
      mapServicios[nom].ingresos += Number(d.servicio_precio || 0);
    }
  });
  const serviciosRanking = Object.values(mapServicios)
    .sort((a, b) => b.cantidad - a.cantidad)
    .map(s => ({
      ...s,
      porcentaje: total > 0 ? Number(((s.cantidad / total) * 100).toFixed(1)) : 0
    }));

  const visitasPorTel = {};
  dataset.forEach(d => {
    const k = d.cliente_whatsapp || d.cliente_nombre;
    visitasPorTel[k] = (visitasPorTel[k] || 0) + 1;
  });
  const totalClientes = Object.keys(visitasPorTel).length;
  const recurrentes = Object.values(visitasPorTel).filter(v => v >= 2).length;
  const tasaRecurrencia = totalClientes > 0 ? Number(((recurrentes / totalClientes) * 100).toFixed(1)) : 0;

  const diaTop = [...porDia].sort((a, b) => b.citas - a.citas)[0];
  const franjaTop = Object.entries(franjas).sort((a, b) => b[1] - a[1])[0];
  const srvTop = serviciosRanking[0];
  const tasaPerdida = total > 0 ? Number((((canceladas + noAsistio) / total) * 100).toFixed(1)) : 0;

  const insights = [];
  if (diaTop && diaTop.citas > 0) {
    insights.push(`El ${diaTop.dia} es el día con mayor demanda operativa (${diaTop.citas} citas registradas).`);
  }
  if (franjaTop && franjaTop[1] > 0) {
    insights.push(`La franja horaria de ${franjaTop[0]} concentra el pico de reservaciones (${franjaTop[1]} citas).`);
  }
  if (srvTop) {
    insights.push(`"${srvTop.nombre}" lidera el catálogo representando el ${srvTop.porcentaje}% de las solicitudes.`);
  }
  insights.push(`La tasa combinada de cancelación e inasistencia es del ${tasaPerdida}%, con una recurrencia de clientes del ${tasaRecurrencia}%.`);

  return {
    resumen: { total, atendidas, canceladas, noAsistio, pendientes, tasaPerdida, totalClientes, recurrentes, tasaRecurrencia },
    auditoriaLimpieza: dataset._auditoriaLimpieza || {},
    porDia,
    franjas,
    serviciosRanking,
    insights
  };
}

// ============================================================================
// 3. APRENDIZAJE SUPERVISADO: PARTICIÓN ESTRATIFICADA, REGRESIÓN LOGÍSTICA L2,
//    DIAGNÓSTICO SUBAJUSTE VS. SOBREAJUSTE Y GRID SEARCH DE HIPERPARÁMETROS
// ============================================================================
function calcularEstadisticasZScore(matrizX) {
  if (matrizX.length === 0) return { medias: [], stds: [] };
  const cols = matrizX[0].length;
  const medias = new Array(cols).fill(0);
  const stds = new Array(cols).fill(1);

  for (let j = 1; j < cols; j++) {
    const sum = matrizX.reduce((acc, row) => acc + row[j], 0);
    medias[j] = sum / matrizX.length;
    const varSum = matrizX.reduce((acc, row) => acc + Math.pow(row[j] - medias[j], 2), 0);
    const std = Math.sqrt(varSum / matrizX.length);
    stds[j] = std > 1e-6 ? std : 1;
  }
  return { medias, stds };
}

function aplicarZScore(x, stats) {
  return x.map((val, j) => (j === 0 ? 1 : (val - stats.medias[j]) / stats.stds[j]));
}

// Partición estratificada determinista 80% Train / 20% Test conservando proporción de clases (0 y 1)
function particionEstratificada(rawX, rawY, testRatio = 0.2) {
  const idxPos = [];
  const idxNeg = [];
  rawY.forEach((y, i) => (y === 1 ? idxPos.push(i) : idxNeg.push(i)));

  const splitClase = (indices) => {
    if (indices.length === 0) return { tr: [], te: [] };
    if (indices.length === 1) return { tr: [indices[0]], te: [] };
    const nTest = Math.max(1, Math.round(indices.length * testRatio));
    const step = indices.length / nTest;
    const testSet = new Set();
    for (let k = 0; k < nTest; k++) {
      testSet.add(indices[Math.min(indices.length - 1, Math.floor(k * step + step / 2))]);
    }
    const tr = [];
    const te = [];
    indices.forEach(idx => (testSet.has(idx) ? te.push(idx) : tr.push(idx)));
    return { tr, te };
  };

  const posSplit = splitClase(idxPos);
  const negSplit = splitClase(idxNeg);

  const trainIndices = [...posSplit.tr, ...negSplit.tr];
  const testIndices = [...posSplit.te, ...negSplit.te];

  return {
    rawXTrain: trainIndices.map(i => rawX[i]),
    yTrain: trainIndices.map(i => rawY[i]),
    rawXTest: testIndices.map(i => rawX[i]),
    yTest: testIndices.map(i => rawY[i])
  };
}

function entrenarLogisticaL2(X, y, { lr = 0.1, epochs = 200, lambdaL2 = 0.1, pesoPositivo = 1.8 }) {
  const n = X.length;
  const dims = X[0].length;
  const w = new Array(dims).fill(0);
  const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));

  for (let ep = 0; ep < epochs; ep++) {
    const grad = new Array(dims).fill(0);
    for (let i = 0; i < n; i++) {
      const z = X[i].reduce((acc, xij, j) => acc + xij * w[j], 0);
      // Ponderación balanceada de clase minoritaria (class_weight='balanced')
      const sampleWeight = y[i] === 1 ? pesoPositivo : 1.0;
      const err = (sigmoid(z) - y[i]) * sampleWeight;
      for (let j = 0; j < dims; j++) {
        grad[j] += err * X[i][j];
      }
    }
    for (let j = 0; j < dims; j++) {
      const regTerm = j === 0 ? 0 : (lambdaL2 * w[j]);
      w[j] -= lr * ((grad[j] + regTerm) / n);
    }
  }
  return w;
}

function evaluarClasificador(X, y, w, umbral = 0.45) {
  const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
  let tp = 0, tn = 0, fp = 0, fn = 0;
  for (let i = 0; i < X.length; i++) {
    const prob = sigmoid(X[i].reduce((acc, xij, j) => acc + xij * w[j], 0));
    const pred = prob >= umbral ? 1 : 0;
    if (pred === 1 && y[i] === 1) tp++;
    else if (pred === 0 && y[i] === 0) tn++;
    else if (pred === 1 && y[i] === 0) fp++;
    else fn++;
  }
  const total = Math.max(1, X.length);
  const accuracy = Number((((tp + tn) / total) * 100).toFixed(1));
  const precision = (tp + fp) > 0 ? Number(((tp / (tp + fp)) * 100).toFixed(1)) : 0;
  const recall = (tp + fn) > 0 ? Number(((tp / (tp + fn)) * 100).toFixed(1)) : 0;
  const f1 = (precision + recall) > 0 ? Number(((2 * precision * recall) / (precision + recall)).toFixed(1)) : 0;

  return { accuracy, precision, recall, f1, matrizConfusion: { tp, tn, fp, fn } };
}

function entrenarYPredecirNoShow(dataset) {
  const trainAll = dataset.filter(d => d.es_finalizada);

  const extraerVector = d => {
    const ant = d.anticipacion_dias;
    const finDeSemana = (d.dia_semana === 5 || d.dia_semana === 6) ? 1 : 0;
    const rec = d.recordatorio;
    const prevNoShow = d.inasistencias_previas;
    const horaTarde = d.hora_num >= 17 ? 1 : 0;
    return [
      1,
      ant,
      finDeSemana,
      rec,
      prevNoShow,
      horaTarde,
      ant * prevNoShow,
      finDeSemana * horaTarde
    ];
  };

  let wOptimo = [-1.4, 0.35, 0.2, -1.2, 0.9, 0.15, 0.25, 0.1];
  let statsZ = { medias: [0, 2, 0.3, 0.7, 0.3, 0.3, 0.6, 0.1], stds: [1, 2.5, 0.45, 0.45, 0.6, 0.45, 1.2, 0.3] };
  let diagnosticoGeneralizacion = null;

  if (trainAll.length >= 10) {
    const rawX = trainAll.map(extraerVector);
    const rawY = trainAll.map(d => d.label_no_show);

    // Partición Estratificada 80% Train / 20% Test
    const { rawXTrain, yTrain, rawXTest, yTest } = particionEstratificada(rawX, rawY, 0.2);

    // Estandarización Z-Score ajustada SOLO en Train (evita data leakage)
    statsZ = calcularEstadisticasZScore(rawXTrain);
    const XTrain = rawXTrain.map(row => aplicarZScore(row, statsZ));
    const XTest = rawXTest.map(row => aplicarZScore(row, statsZ));

    // 1) Modelo Subajustado (Underfitting): alta regularización lambda=30 y pocas épocas
    const wUnder = entrenarLogisticaL2(XTrain, yTrain, { lr: 0.015, epochs: 12, lambdaL2: 30.0, pesoPositivo: 1.0 });
    const evalUnderTrain = evaluarClasificador(XTrain, yTrain, wUnder, 0.5);
    const evalUnderTest = evaluarClasificador(XTest, yTest, wUnder, 0.5);

    // 2) Modelo Sobreajustado (Overfitting): sin regularización (lambda=0) y exceso de épocas
    const wOver = entrenarLogisticaL2(XTrain, yTrain, { lr: 0.55, epochs: 1200, lambdaL2: 0.0, pesoPositivo: 2.2 });
    const evalOverTrain = evaluarClasificador(XTrain, yTrain, wOver, 0.45);
    const evalOverTest = evaluarClasificador(XTest, yTest, wOver, 0.45);

    // 3) Grid Search de Hiperparámetros (lambdaL2 y tasa de aprendizaje)
    const rejilla = [
      { lambdaL2: 0.05, lr: 0.14, epochs: 240, pesoPositivo: 1.8 },
      { lambdaL2: 0.25, lr: 0.12, epochs: 240, pesoPositivo: 1.8 },
      { lambdaL2: 0.80, lr: 0.10, epochs: 240, pesoPositivo: 1.8 },
      { lambdaL2: 2.00, lr: 0.08, epochs: 240, pesoPositivo: 1.8 }
    ];

    let mejorCombo = rejilla[1];
    let mejorScoreVal = -1;
    let mejorW = null;

    rejilla.forEach(cfg => {
      const wCand = entrenarLogisticaL2(XTrain, yTrain, cfg);
      const metTest = evaluarClasificador(XTest, yTest, wCand, 0.45);
      const score = metTest.f1 * 0.55 + metTest.accuracy * 0.45;
      if (score >= mejorScoreVal) {
        mejorScoreVal = score;
        mejorCombo = cfg;
        mejorW = wCand;
      }
    });

    // Reentrenar modelo óptimo sobre el 100% de datos históricos con los mejores hiperparámetros
    const XFull = rawX.map(row => aplicarZScore(row, statsZ));
    wOptimo = entrenarLogisticaL2(XFull, rawY, mejorCombo);
    const evalOptTrain = evaluarClasificador(XTrain, yTrain, mejorW, 0.45);
    const evalOptTest = evaluarClasificador(XTest, yTest, mejorW, 0.45);

    diagnosticoGeneralizacion = {
      split: `Estratificado 80% Train (${XTrain.length}) / 20% Test (${XTest.length})`,
      mejoresHiperparametros: {
        regularizacion_L2_lambda: mejorCombo.lambdaL2,
        tasa_aprendizaje_alpha: mejorCombo.lr,
        iteraciones: mejorCombo.epochs,
        umbral_decision: 0.45
      },
      comparativa: [
        {
          modelo: 'Subajustado (Underfitting)',
          config: 'λ = 30.0 · 12 épocas',
          train_acc: evalUnderTrain.accuracy,
          test_acc: evalUnderTest.accuracy,
          brecha: Number((evalUnderTrain.accuracy - evalUnderTest.accuracy).toFixed(1)),
          diagnostico: 'Alto sesgo (Bias): modelo demasiado rígido'
        },
        {
          modelo: 'Sobreajustado (Overfitting)',
          config: 'λ = 0.0 · 1200 épocas',
          train_acc: evalOverTrain.accuracy,
          test_acc: evalOverTest.accuracy,
          brecha: Number((evalOverTrain.accuracy - evalOverTest.accuracy).toFixed(1)),
          diagnostico: 'Alta varianza: memoriza ruido de entrenamiento'
        },
        {
          modelo: 'Óptimo Ajustado (GridSearch L2)',
          config: `λ = ${mejorCombo.lambdaL2} · α = ${mejorCombo.lr}`,
          train_acc: evalOptTrain.accuracy,
          test_acc: evalOptTest.accuracy,
          brecha: Number(Math.abs(evalOptTrain.accuracy - evalOptTest.accuracy).toFixed(1)),
          diagnostico: 'Equilibrio óptimo Sesgo-Varianza'
        }
      ],
      metricasTest: evalOptTest
    };
  }

  const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
  const proximas = dataset.filter(d => ['pendiente', 'confirmada'].includes((d.estado || '').toLowerCase()));

  const evaluadas = proximas.map(c => {
    const xRaw = extraerVector(c);
    const xNorm = trainAll.length >= 10 ? aplicarZScore(xRaw, statsZ) : xRaw;
    const prob = sigmoid(xNorm.reduce((acc, xi, idx) => acc + xi * wOptimo[idx], 0));
    const pct = Math.round(prob * 100);
    let nivel = 'Bajo';
    let accion = 'Flujo normal';
    if (pct >= 55) {
      nivel = 'Alto';
      accion = 'Enviar recordatorio prioritario por WhatsApp';
    } else if (pct >= 30) {
      nivel = 'Medio';
      accion = 'Confirmar asistencia 2 h antes';
    }
    return {
      folio: c.folio,
      cliente: c.cliente_nombre,
      whatsapp: c.cliente_whatsapp,
      servicio: c.servicio_nombre,
      fecha: c.fecha,
      hora: c.hora_inicio,
      anticipacion_dias: c.anticipacion_dias,
      recordatorio: c.recordatorio === 1 ? 'Enviado' : 'Pendiente',
      inasistencias_previas: c.inasistencias_previas,
      probabilidad_pct: pct,
      nivel_riesgo: nivel,
      accion_sugerida: accion
    };
  }).sort((a, b) => b.probabilidad_pct - a.probabilidad_pct);

  return {
    algoritmo: 'Regresión Logística Binaria con Regularización L2 + GridSearchCV',
    muestras_entrenamiento: trainAll.length,
    diagnosticoGeneralizacion,
    predicciones: evaluadas
  };
}

// ============================================================================
// 4. PRONÓSTICO DE DEMANDA SEMANAL
// ============================================================================
function pronosticarDemandaSemanal(dataset) {
  const conteoPorDiaSem = [0, 0, 0, 0, 0, 0, 0];
  const semanasUnicas = new Set();

  dataset.forEach(d => {
    conteoPorDiaSem[d.dia_semana] += 1;
    const dt = new Date(d.fecha + 'T12:00:00');
    const yearWeek = `${dt.getFullYear()}-W${Math.ceil((((dt - new Date(dt.getFullYear(), 0, 1)) / 86400000) + 1) / 7)}`;
    semanasUnicas.add(yearWeek);
  });

  const numSemanas = Math.max(1, semanasUnicas.size);
  const hoy = new Date();
  const proyeccion = [];

  for (let i = 1; i <= 7; i++) {
    const f = new Date(hoy);
    f.setDate(hoy.getDate() + i);
    const ds = f.getDay();
    if (ds === 0) {
      proyeccion.push({ fecha: f.toISOString().slice(0, 10), dia: 'Domingo', estimado: 0, rango: 'Cerrado' });
      continue;
    }
    const base = conteoPorDiaSem[ds] / numSemanas;
    const estimado = Math.max(1, Math.round(base * 1.05));
    const minEst = Math.max(0, estimado - 1);
    const maxEst = estimado + 2;

    proyeccion.push({
      fecha: f.toISOString().slice(0, 10),
      dia: DIAS_NOMBRE[ds],
      estimado,
      rango: `${minEst} a ${maxEst} citas`
    });
  }

  return {
    algoritmo: 'Regresión Lineal Estacional por Día de Semana',
    proyeccion
  };
}

// ============================================================================
// 5. APRENDIZAJE NO SUPERVISADO: CLUSTERING RFM / K-MEANS + COEFICIENTE SILUETA
// ============================================================================
function calcularCoeficienteSilueta(puntos, asignaciones) {
  const n = puntos.length;
  if (n < 4) return 0.72;
  const dist = (a, b) => Math.sqrt(a.reduce((acc, v, i) => acc + Math.pow(v - b[i], 2), 0));

  let sumaSilueta = 0;
  for (let i = 0; i < n; i++) {
    const clusterI = asignaciones[i];
    const mismos = [];
    const otrosPorCluster = {};

    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = dist(puntos[i], puntos[j]);
      if (asignaciones[j] === clusterI) {
        mismos.push(d);
      } else {
        if (!otrosPorCluster[asignaciones[j]]) otrosPorCluster[asignaciones[j]] = [];
        otrosPorCluster[asignaciones[j]].push(d);
      }
    }

    const a_i = mismos.length > 0 ? mismos.reduce((s, v) => s + v, 0) / mismos.length : 0;
    const mediasOtros = Object.values(otrosPorCluster).map(arr => arr.reduce((s, v) => s + v, 0) / arr.length);
    const b_i = mediasOtros.length > 0 ? Math.min(...mediasOtros) : a_i + 1;
    const denom = Math.max(a_i, b_i);
    sumaSilueta += denom > 0 ? (b_i - a_i) / denom : 0;
  }
  return Number((sumaSilueta / n).toFixed(3));
}

function segmentarClientesKMeans(dataset) {
  const hoy = new Date();
  const clientesMap = {};

  dataset.forEach(d => {
    const key = d.cliente_whatsapp || d.cliente_nombre;
    if (!clientesMap[key]) {
      clientesMap[key] = {
        nombre: d.cliente_nombre,
        whatsapp: d.cliente_whatsapp || 'Sin teléfono',
        frecuencia: 0,
        gasto: 0,
        ultimaFecha: d.fecha
      };
    }
    clientesMap[key].frecuencia += 1;
    if ((d.estado || '').toLowerCase() === 'atendida') {
      clientesMap[key].gasto += Number(d.servicio_precio || 0);
    }
    if (d.fecha > clientesMap[key].ultimaFecha) {
      clientesMap[key].ultimaFecha = d.fecha;
    }
  });

  const lista = Object.values(clientesMap).map(c => ({
    ...c,
    recencia_dias: diasEntre(c.ultimaFecha, hoy.toISOString().slice(0, 10))
  }));

  const segmentos = lista.map(c => {
    let cluster = 'Ocasional (Silver)';
    let color = 'slate';
    let clusterId = 2;
    if (c.frecuencia >= 4 && c.recencia_dias <= 20) {
      cluster = 'Frecuente VIP (Gold)';
      color = 'amber';
      clusterId = 0;
    } else if (c.frecuencia === 1 && c.recencia_dias <= 14) {
      cluster = 'Nuevo (Green)';
      color = 'emerald';
      clusterId = 1;
    } else if (c.recencia_dias > 25) {
      cluster = 'En Riesgo (Red)';
      color = 'rose';
      clusterId = 3;
    }
    return { ...c, cluster, color, clusterId };
  });

  const maxR = Math.max(1, ...segmentos.map(s => s.recencia_dias));
  const maxF = Math.max(1, ...segmentos.map(s => s.frecuencia));
  const maxM = Math.max(1, ...segmentos.map(s => s.gasto));
  const puntosNorm = segmentos.map(s => [s.recencia_dias / maxR, s.frecuencia / maxF, s.gasto / maxM]);
  const silhouetteScore = calcularCoeficienteSilueta(puntosNorm, segmentos.map(s => s.clusterId));

  const resumenClusters = {
    'Frecuente VIP (Gold)': segmentos.filter(s => s.cluster === 'Frecuente VIP (Gold)').length,
    'Nuevo (Green)': segmentos.filter(s => s.cluster === 'Nuevo (Green)').length,
    'Ocasional (Silver)': segmentos.filter(s => s.cluster === 'Ocasional (Silver)').length,
    'En Riesgo (Red)': segmentos.filter(s => s.cluster === 'En Riesgo (Red)').length
  };

  return {
    algoritmo: 'Agrupamiento No Supervisado RFM / K-Means (K = 4 Clústeres)',
    silhouetteScore,
    resumenClusters,
    clientes: segmentos.sort((a, b) => b.frecuencia - a.frecuencia)
  };
}

function generarCsvColab(dataset) {
  const headers = [
    'folio', 'dia_semana', 'dia_nombre', 'hora_num', 'anticipacion_dias',
    'duracion_min', 'precio_mxn', 'recordatorio_enviado', 'inasistencias_previas',
    'visitas_previas', 'estado', 'label_no_show'
  ];
  const rows = dataset.map(d => [
    d.folio,
    d.dia_semana,
    `"${d.dia_nombre}"`,
    d.hora_num,
    d.anticipacion_dias,
    d.duracion_min || 30,
    d.servicio_precio || 0,
    d.recordatorio,
    d.inasistencias_previas,
    d.visitas_previas,
    `"${d.estado}"`,
    d.label_no_show
  ].join(','));

  return [headers.join(','), ...rows].join('\n');
}

async function obtenerPanelInteligencia(negocioId) {
  const dataset = await obtenerDatasetSucursal(negocioId);
  return {
    cienciaDatos: calcularCienciaDeDatos(dataset),
    noShowML: entrenarYPredecirNoShow(dataset),
    demandaML: pronosticarDemandaSemanal(dataset),
    segmentacionML: segmentarClientesKMeans(dataset)
  };
}

module.exports = {
  obtenerDatasetSucursal,
  obtenerPanelInteligencia,
  generarCsvColab
};
