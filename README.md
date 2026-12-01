# Datey — Sistema Digital de Reservación de Citas y Chatbot WhatsApp

Plataforma web integral desarrollada para la gestión de citas, control de horarios, personalización de sucursales y notificaciones automatizadas mediante un Chatbot de WhatsApp.

## Arquitectura y Seguridad de Accesos
- **Portal Público para Clientes (`http://localhost:3000`):** Directorio de establecimientos y páginas individuales de reservación (`/?negocio=<slug>`). No muestra enlaces ni accesos al panel de administración.
- **Acceso Privado para Administradores (`http://localhost:3000/acceso-admin`):** Ruta exclusiva para propietarios de sucursales. El panel administrativo (`/admin.html`) está protegido a nivel servidor mediante cookies de sesión `HttpOnly` y tokens Bearer; cualquier intento de acceso sin autenticación redirige automáticamente al portal público.
- **Chatbot Automatizado de WhatsApp (`services/whatsappBot.js`):**
  - Envía confirmación automática con folio, fecha, hora y ubicación al registrar una cita.
  - Envía automáticamente un **mensaje de disculpa** con enlace para reagendar cuando un administrador cancela una cita.
  - Responde consultas básicas de horarios y ubicación de forma autónoma y permite vincular un número real mediante código QR desde la pestaña **Chatbot WhatsApp** del panel.

## Instalación y Ejecución
```bash
npm install
npm start
```
