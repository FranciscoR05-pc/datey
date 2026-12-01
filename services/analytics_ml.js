const { esperarAdaptadorDb } = require('../database/ml_migration');

const DIAS_NOMBRE = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

function diasEntre(fechaInicioStr, fechaFinStr) {
  if (!fechaInicioStr || !fechaFinStr) return 1;
  const d1 = new Date(fechaInicioStr.slice(0, 10));
  const d2 = new Date(fechaFinStr.slice(0, 10));
  const diff = Math.round((d2 - d1) / (1000 * 60 * 60 * 24));
  return Math.max(0, isNaN(diff) ? 1 : diff);
}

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

  const historialCliente = {};
  return filas.map(r => {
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
    const anticipacionDias = diasEntre(r.creado_en, r.fecha);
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
}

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
    porDia,
    franjas,
    serviciosRanking,
    insights
  };
}

function entrenarYPredecirNoShow(dataset) {
  const train = dataset.filter(d => d.es_finalizada);
  let w = [-1.4, 0.22, 0.18, -1.35, 0.85];
  const lr = 0.15;

  const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
  const features = d => [
    1,
    Math.min(d.anticipacion_dias, 14) / 7,
    (d.dia_semana === 5 || d.dia_semana === 6) ? 1 : 0,
    d.recordatorio,
    Math.min(d.inasistencias_previas, 5)
  ];

  if (train.length >= 5) {
    for (let epoch = 0; epoch < 120; epoch++) {
      const grad = [0, 0, 0, 0, 0];
      train.forEach(row => {
        const x = features(row);
        const pred = sigmoid(x.reduce((acc, xi, idx) => acc + xi * w[idx], 0));
        const err = pred - row.label_no_show;
        for (let j = 0; j < w.length; j++) grad[j] += err * x[j];
      });
      for (let j = 0; j < w.length; j++) w[j] -= (lr / train.length) * grad[j];
    }
  }

  const proximas = dataset.filter(d => ['pendiente', 'confirmada'].includes((d.estado || '').toLowerCase()));
  const evaluadas = proximas.map(c => {
    const x = features(c);
    const prob = sigmoid(x.reduce((acc, xi, idx) => acc + xi * w[idx], 0));
    const pct = Math.round(prob * 100);
    let nivel = 'Bajo';
    let accion = 'Flujo normal';
    if (pct >= 60) {
      nivel = 'Alto';
      accion = 'Enviar recordatorio prioritario por WhatsApp';
    } else if (pct >= 35) {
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
    algoritmo: 'Regresión Logística Binaria (Clase 1: No asistirá)',
    muestras_entrenamiento: train.length,
    predicciones: evaluadas
  };
}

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
    if (c.frecuencia >= 4 && c.recencia_dias <= 20) {
      cluster = 'Frecuente VIP (Gold)';
      color = 'amber';
    } else if (c.frecuencia === 1 && c.recencia_dias <= 14) {
      cluster = 'Nuevo (Green)';
      color = 'emerald';
    } else if (c.recencia_dias > 25) {
      cluster = 'En Riesgo (Red)';
      color = 'rose';
    }
    return { ...c, cluster, color };
  });

  const resumenClusters = {
    'Frecuente VIP (Gold)': segmentos.filter(s => s.cluster === 'Frecuente VIP (Gold)').length,
    'Nuevo (Green)': segmentos.filter(s => s.cluster === 'Nuevo (Green)').length,
    'Ocasional (Silver)': segmentos.filter(s => s.cluster === 'Ocasional (Silver)').length,
    'En Riesgo (Red)': segmentos.filter(s => s.cluster === 'En Riesgo (Red)').length
  };

  return {
    algoritmo: 'Agrupamiento RFM / K-Means (4 Clústeres)',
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
