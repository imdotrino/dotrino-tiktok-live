# dotrino-tiktok-live

> **Parte del ecosistema [Dotrino](https://dotrino.com).** Dotrino es un ecosistema de aplicaciones centradas en la privacidad de los datos: tu información es tuya, y las decisiones sobre ella también — qué compartes, con quién, cuándo y por qué. Sin anuncios, sin cookies, sin rastreo de datos, sin vender tu identidad a nadie.

Lleva tu **directo de TikTok** a **[gridgame](https://gridgame.dotrino.com)**:

- **El chat y los regalos** de tu directo llegan a tu partida, a tus aparatos y a nadie más.
- **Quien te ve puede enlazar su cuenta de TikTok con su perfil de Dotrino.** Pide un código en
  gridgame, lo escribe en el chat de tu directo y queda enlazado. Desde ahí, lo que hace en el
  directo (un comentario, un regalo) se sabe de qué perfil es.
- **El enlace es permanente** hasta que esa persona lo quita, o lo quitas tú.
- **Sus regalos van a SU partida.** A quien tiene el TikTok enlazado, el agente le manda solo sus
  regalos, cada uno con un **recibo firmado por tu cuenta** (`GIFT_AUD` en `src/protocol.js`):
  «el perfil X me mandó 3 Rosas en mi directo». El recibo no caduca y entra en su inventario.
  No es de Dotrino: cualquier streamer que levante su agente firma los suyos.

## Qué ve quién

- **El enlace (qué cuenta de TikTok es qué perfil) lo tiene solo este agente**, cifrado en su
  disco. Todo el directo, con el perfil enlazado, lo reciben solo tus aparatos; cada jugador
  enlazado recibe solo lo que hizo él.
- En el registro de reputación queda **«verificado en TikTok»**, firmado por tu cuenta, **sin el
  usuario de TikTok** (`@dotrino/reputation` `verify`). Quitar el enlace lo borra (`unverify`).
- La conexión al directo va **directa a TikTok, sin terceros**: el agente entra como un
  espectador anónimo, sin tu cuenta de TikTok ni tu sesión. TikTok ve la conexión desde tu IP.
- El lector es propio ([`src/reader.js`](./src/reader.js)) y **no es oficial**: TikTok no tiene
  una API para leer un directo, y puede dejar de funcionar si TikTok cambia algo.

## Cómo funciona

```
TikTok (tu directo) → dotrino-tiktok-live → sellado → tu gridgame
quien te ve: gridgame → «enlazar» → código → lo escribe en el chat → enlazado
```

Es un aparato más de tu cuenta, con su propia llave (`@dotrino/remote-agent`). Habla con
gridgame con la app `gridgame` y todo va sellado. El contrato de mensajes está en
[`src/protocol.js`](./src/protocol.js).

La prueba de que una cuenta de TikTok es de alguien: **solo su dueño puede comentar con ella**.
El código (`DT-XXXXXX`, de `@dotrino/verifier`) vale 5 minutos y es de un solo uso.

## Uso

Cómo ponerlo en marcha y qué ve cada quien: [wiki, «Los juegos» → «Tu directo de TikTok en la
partida»](https://wiki.dotrino.com/apps/juegos/).

## Desarrollo

```sh
npm ci && npm run type-check && npm test
```

## Licencia

MIT — © Dotrino
