# Dominó Master — servidor

Servidor en Node.js con **cuentas**, **premium automático con PayPal**, **salas por país con chat**, **mesas** y **partidas en tiempo real** (2 contra 2, gana el primero en llegar a 100). El servidor reparte las fichas y valida cada jugada, así nadie puede hacer trampa desde su teléfono.

## Qué incluye
| Archivo | Para qué sirve |
|---|---|
| `game.js` | Motor del dominó (reglas, turnos, pases, puntos, bot). `npm test` simula 300 partidas completas. |
| `server.js` | API HTTP, PayPal, base de datos SQLite, Socket.IO (salas, chat, mesas, partidas). |
| `.env.example` | Variables de configuración (se copia a `.env`). |
| `public/` | Carpeta donde va la app web del juego. |

## Probar en tu computadora
1. Instala Node.js 20.6 o más nuevo.
2. `npm install`
3. Copia `.env.example` a `.env` y completa al menos `JWT_SECRET`, `ADMIN_EMAIL` y `ADMIN_PASSWORD`.
4. `npm test` (comprueba el motor) y luego `npm run dev` (lee el archivo `.env`). En un hosting se usa `npm start` y las variables se escriben en el panel del hosting.
5. Abre `http://localhost:3000`. El administrador entra con el correo y la contraseña del `.env`; cámbiala desde el panel.

## Publicarlo en internet
Sirve cualquier hosting con Node.js y disco persistente (Render, Railway, Fly.io o un VPS). Configura las mismas variables del `.env` en el panel del hosting, usa **HTTPS** y apunta `BASE_URL` a tu dominio. Con SQLite el archivo `data.db` debe estar en un disco persistente; si esperas mucho tráfico conviene migrar a PostgreSQL. Haz copias de seguridad de la base de datos.

## Premium automático con PayPal
1. En https://developer.paypal.com crea una app (primero en *sandbox*) y copia `PAYPAL_CLIENT_ID` y `PAYPAL_SECRET`.
2. En esa app crea un **webhook** a `https://TU-DOMINIO/api/paypal/webhook` con el evento `CHECKOUT.ORDER.APPROVED` y copia su ID en `PAYPAL_WEBHOOK_ID`.
3. El botón de la app llama a `POST /api/premium/order` (con la sesión del usuario). El servidor crea un pago de **$15 USD** ligado al usuario, lo manda a PayPal y, cuando PayPal confirma, suma **1 año** de premium. Un mismo pago nunca se aplica dos veces.
4. Cuando todo funcione en sandbox, cambia `PAYPAL_ENV=live` y usa las credenciales reales.

> El enlace fijo de PayPal que usabas antes no dice quién paga, por eso no sirve para activar solo. Este flujo sí.

## Reglas ya implementadas
- Gratis: **1 mesa por semana**; unirse a mesas de otros es ilimitado. Premium: mesas ilimitadas hasta su fecha de vencimiento.
- Mesas aleatorias: solo jugadores reales. En mesas con invitados puedes elegir jugadores, **Bots** (manual) o dejar el puesto para un jugador real.
- Si un jugador se desconecta o pasa **1 minuto sin jugar**, entra un bot; al reconectarse recupera su lugar en la misma partida.
- Ranking: al terminar la partida, ganadores **+5** y perdedores **−5** (mínimo 0).
- Recuperar contraseña con código de 6 dígitos por correo (necesita `SMTP_URL`; sin él, el código sale en la consola). La cuenta de administrador cambia su correo y contraseña desde su panel.

## API (resumen)
`POST /api/register` · `POST /api/login` · `GET/POST /api/me` · `POST /api/recover/request` · `POST /api/recover/confirm` · `POST /api/premium/order` · `GET /api/admin/users?q=` · `POST /api/admin/users/:id/premium {days, demo}` · `POST /api/admin/users/:id/revoke`

Eventos de Socket.IO (conectar con `auth: {token}`): `room:join`, `chat:send`, `table:create {mode, slots}`, `table:join`, `invite:accept`, `table:leave`, `table:resume`, `game:play {tile, side}`. El servidor envía `room:update`, `chat:msg`, `table:state`, `game:state`, `game:end`, `invite` y `error:msg`.

## Cliente web (carpeta `public/`)
`public/index.html` es el juego completo, ya conectado a este servidor: página de inicio, registro e inicio de sesión (con contraseña), recuperar contraseña, plan anual con PayPal, salas por país con chat y lista de jugadores disponibles, mesas aleatorias y con invitados (con Bots manuales), partida con fichas arrastrables, reacciones con sonido, reconexión y panel de administrador. Se abre en `http://localhost:3000` y se publica junto con el servidor.

Diferencias con la demo: ya no hay datos simulados; la siguiente mano empieza sola a los 8 segundos; al terminar la partida el botón es **Volver a la sala** (el ranking se guarda en la base de datos).

## Estado de las pruebas
- Motor del juego: 300 partidas simuladas completas, sin errores (`npm test`).
- Cliente: se ejecutó con estados reales del motor en ~49.000 pantallas simuladas, sin errores.
- Servidor (cuentas, PayPal, Socket.IO): revisado en sintaxis, pero **todavía no se ha ejecutado de punta a punta**. Pruébalo en sandbox de PayPal con 2 o 3 teléfonos antes de cobrar.
- Pendiente para después: panel de reportes y bloqueo de usuarios en el chat, app móvil con Flutter, y pasar de SQLite a PostgreSQL si crece el tráfico.
