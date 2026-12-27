<div align="center">

<img src="icons/icon-192.png" width="96" height="96" alt="Овқат">

# Овқат — Масаллиқлардан таом ва рецепт таклифлари

**Масаллиқларни киритиб, улардан тайёрланадиган таом ғоялари ва танланган таом учун рецепт олишга ёрдам берадиган веб-илова.**

[**Иловани очиш → abuyahyo.github.io/ovqat**](https://abuyahyo.github.io/ovqat/)

</div>

## Имкониятлар

- Масаллиқларни қўлда киритиш ёки тез танлаш.
- Киритилган масаллиқларга мос таом ғояларини AI орқали олиш.
- Таклифлардан таомни танлаб, порциялар сонига мос рецепт сўраш.
- Янги таом таклифларини қайта олиш.
- Ўзбекча интерфейс, PWA ўрнатиш ва браузерда натижаларни кэшлаш.

## Техник ишлаш

- `app.js` масаллиқлар бўйича Gemini API’га сўров юборади.
- `worker.js` — Gemini API сўровларини Cloudflare Worker орқали ўтказади. `GEMINI_API_KEY` Worker муҳитида махфий сақланади.
- `sw.js` — браузер Service Worker’и; илова файлларини офлайн очиш учун кэшлайди. Янги AI таклифлари ва рецептларини олиш учун интернет керак.

`wrangler.toml`даги `OVQAT_RATE_LIMIT` binding’ини deploy қилиш учун **Wrangler 4.36.0 ёки ундан янги** версия керак. Лимит Cloudflare location бўйича тахминий ҳисобланади; у глобал қатъий лимит ҳам, тўлиқ аутентификация ҳам эмас.

## Локал ишга тушириш

```bash
git clone https://github.com/abuyahyo/ovqat.git
cd ovqat
npx serve .
```

AI функцияларидан фойдаланиш учун `worker.js`ни Cloudflare Worker’га жойлаштириб, `GEMINI_API_KEY` ни Worker secret сифатида созлаш керак.

## English

# Ovqat — Ingredient-Based Dish and Recipe Suggestions

A web app that uses the ingredients you enter to suggest dishes and generate a recipe for a selected dish.

[**Open the app → abuyahyo.github.io/ovqat**](https://abuyahyo.github.io/ovqat/)

### Features

- Enter ingredients manually or choose quick suggestions.
- Get AI-generated dish ideas based on the selected ingredients.
- Select a dish and request a recipe sized for the chosen number of servings.
- Generate another set of suggestions.
- Uzbek interface, PWA installation, and browser-side result caching.

### Architecture and offline behavior

- `app.js` sends ingredient and recipe requests to Gemini through the Cloudflare Worker in `worker.js`.
- Set `GEMINI_API_KEY` as a Cloudflare Worker secret; it is not placed in the frontend.
- `sw.js` is the browser Service Worker that caches app files for offline opening. Fresh AI suggestions and recipes require an internet connection.

### Local usage

```bash
git clone https://github.com/abuyahyo/ovqat.git
cd ovqat
npx serve .
```

Deploy `worker.js` as a Cloudflare Worker with **Wrangler 4.36.0 or newer**, configure `GEMINI_API_KEY` as a Worker secret, and deploy the `OVQAT_RATE_LIMIT` binding from `wrangler.toml` to enable AI features. The limiter is approximate per Cloudflare location; it is not a global hard cap or full authentication.
