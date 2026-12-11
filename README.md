# Ruleta DBD

Overlay para OBS con una ruleta de perks de **Dead by Daylight** que maneja el chat de **Twitch** o **Kick**.

- `!dbdRoullete [perfil] [killer|survivor]` gira la ruleta y salen 4 perks del perfil.
- `!dbdRoulleteSet [perfil] [killer|survivor]` igual, pero cada opción es un set de perks (del tamaño del separador, o la build entera sin separador) y el set votado entra completo a la build.
- `!dbdVote 1-4` vota. Al terminar el tiempo gana la más votada y pasa a la build en pantalla.
- El chat puede **comprar** perks que el streamer habilita en cada perfil:
  - **Twitch:** con Bits (`Cheer100 !dbdBuy me la pela`) o con una recompensa de puntos de canal que pida texto.
  - **Kick:** con Kicks (el nombre de la perk va en el mensaje del regalo) o con una recompensa del canal.
- `!dbdReroll [puesto]` (solo mods) tira la ruleta de nuevo para ese puesto y la votada lo reemplaza; sin número, la última que salió.
- `!dbdRerollSet [set]` (solo mods) igual que el reroll pero para un set entero (por defecto pueden repetirse perks del set viejo; se cambia en Ajustes) (el grupo entre separadores, o la build completa sin separador); sin número, el set de la última perk que salió.
- Cada comando acepta alias configurables (ej. `!dvote1` como `!dbdVote 1`).
- `!dbdAddMatch` / `!dbdAddEscape` (solo mods) suman partidas y escapes al contador opcional; `!dbdResetMatches` los pone en cero. Con el tilde de Ajustes, cada escape también suma una partida.
- `!dbdReset` y `!dbdCancel` (solo mods) vacían la build o cancelan la votación.

La web de configuración (https://dbd-ruleta.fapret.com) tiene login con Twitch o Kick. Ahí se crean perfiles
marcando los personajes que tenés (se suman sus perks), agregando o quitando perks sueltas y eligiendo cuáles se pueden comprar y con qué alias.

## Cómo está armado

| Parte | Dónde | Qué hace |
| --- | --- | --- |
| `site/` | GitHub Pages (`dbd-ruleta.fapret.com`) | Web de configuración (`index.html`) y overlay (`overlay.html`). Estático. |
| `worker/` | Cloudflare Worker (`dbd-ruleta-api.fapret.com`) + D1 | Login OAuth, guarda perfiles y recibe los webhooks de Kick. |
| `scripts/update-data.mjs` | GitHub Action semanal | Baja perks, personajes (con nombres en español) e íconos de [dbd.tricky.lol](https://dbd.tricky.lol) a `site/data/`. |

- **Twitch:** el overlay se conecta al chat por IRC anónimo (no necesita tokens) y lee los tags de Bits y canjes.
- **Twitch y Kick a la vez:** desde la web se puede vincular la otra plataforma; comparten perfiles y el overlay lee los dos chats.
- **Kick:** el Worker se suscribe a los webhooks oficiales `chat.message.sent`, `kicks.gifted` y
  `channel.reward.redemption.updated` cuando el streamer inicia sesión. Guarda solo los comandos `!dbd…`, regalos y canjes en D1,
  y el overlay los consulta cada 2 segundos. Los eventos se borran a los 10 minutos.

## Puesta en marcha

### 1. GitHub Pages
Settings → Pages → Source: **GitHub Actions**. El dominio `dbd-ruleta.fapret.com` ya está en `site/CNAME`.
En Cloudflare DNS: `CNAME dbd-ruleta → fapret.github.io` (con proxy desactivado, nube gris, para que GitHub emita el certificado).

### 2. Apps de Twitch y Kick
- **Twitch:** https://dev.twitch.tv/console/apps → Register Your Application.
  OAuth Redirect URL: `https://dbd-ruleta-api.fapret.com/auth/twitch/callback`. Categoría: *Broadcaster Suite*. Tipo de cliente: *Confidential*.
- **Kick:** https://kick.com/settings/developer → Create App.
  Redirect URL: `https://dbd-ruleta-api.fapret.com/auth/kick/callback`.
  Activá **Enable Webhooks** con la URL `https://dbd-ruleta-api.fapret.com/webhooks/kick`.
  Scopes: leer información de usuario, leer información del canal, leer Puntos del Canal, suscribirse a eventos y leer información de KICKs.

### 3. Secrets del repo (Settings → Secrets and variables → Actions)
| Secret | Valor |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Token con permisos *Workers Scripts: Edit*, *D1: Edit*, *Workers Routes: Edit* y *Zone: Read* de fapret.com (plantilla "Edit Cloudflare Workers" + D1). |
| `CLOUDFLARE_ACCOUNT_ID` | ID de la cuenta de Cloudflare. |
| `D1_DATABASE_ID` | ID de la base D1 `ruleta-dbd`. |
| `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` | De la app de Twitch. |
| `KICK_CLIENT_ID` / `KICK_CLIENT_SECRET` | De la app de Kick. |

Al hacer merge a `main`, el workflow **Desplegar Worker** aplica el esquema de D1, publica el Worker en
`dbd-ruleta-api.fapret.com` y carga los secretos. También se puede correr a mano desde la pestaña Actions.

### Desarrollo local
```sh
cd site && python3 -m http.server 8000
# overlay sin servidor, con un probador de comandos:
open "http://localhost:8000/overlay.html?demo=1"
# demo leyendo el chat real de un canal de Twitch:
open "http://localhost:8000/overlay.html?demo=1&twitch=fapret"
```
Para el Worker: `cd worker && npx wrangler dev` (con un `.dev.vars` que tenga los secretos; `.dev.vars` está en `.gitignore`).

El repo es público: ningún secreto ni ID de cuenta va en el código, todo sale de los secrets de GitHub Actions.

Parámetros del overlay: `key` (obligatorio), `debug=1` (muestra el probador y los IDs de recompensas),
`only=roulette` u `only=build` (para ubicar cada parte como fuente separada en OBS).

Datos de perks e íconos: [dbd.tricky.lol](https://dbd.tricky.lol) y la [wiki de DBD](https://deadbydaylight.wiki.gg). Proyecto no afiliado a Behaviour Interactive.
