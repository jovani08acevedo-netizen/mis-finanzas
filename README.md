# mis-finanzas

Aplicación personal de presupuesto en español, hecha como una página estática.

Incluye registro de ingresos y gastos con método de pago, búsqueda y filtros, navegación por mes o historial completo, análisis de flujo y categorías, límites editables, metas con aportes y gastos recurrentes. En Ajustes puedes exportar JSON/CSV, fusionar o reemplazar datos desde un respaldo, y borrar movimientos, metas y fijos.

## Publicación

El sitio se publica en GitHub Pages mediante el workflow de `.github/workflows/pages.yml` cada vez que se actualiza `main`.

Los movimientos se guardan en el almacenamiento local del navegador (LocalStorage e IndexedDB). No se requiere cuenta para usar la app y los datos no se sincronizan entre dispositivos. Descarga un respaldo desde **Ajustes** para conservar una copia.
