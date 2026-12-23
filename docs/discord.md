# Mute and deafen in Discord

LibreShard 0.8.2 and later can turn a button into **Mute in Discord** or **Deafen in Discord**.
The button lights up while you're muted or deafened, even when you change it in Discord itself.

Discord only lets the applications it has approved control your voice settings. The way around this is to
make **your own application** in Discord's Developer Portal. It takes a few minutes and you only
do it once. Your application stays private: nobody else sees or uses it, and you don't publish
anything.

You need:

- The **Discord desktop app** open on this PC. The browser version can't be controlled.
- Your **Discord account**, the same one you use in the app.

## 1. Make the application

1. In a browser, open [discord.com/developers/applications](https://discord.com/developers/applications)
   and sign in with your Discord account.
2. Press **New Application** (top right).
3. Give it a name, for example `LibreShard`. Only you will see it, in the prompt of step 3 and in
   your authorized apps.
4. Tick the box that accepts Discord's Developer Terms of Service and Developer Policy, then press **Create**.
   Discord may ask you to solve a captcha.

## 2. Copy its ID and secret

1. In your application's menu on the left, open **OAuth2**.
2. Under **Client information**, find **Client ID** and press **Copy**.
3. In LibreShard, open **Settings → Discord** and paste it into **Client ID**.
4. Back in the portal, under **Client Secret**, press **Reset Secret** and confirm. If your account
   has two-factor authentication, Discord asks for a code. Press **Copy**.
   Discord shows the secret only once. If you lose it, reset it again.
5. In LibreShard, paste it into **Client Secret**.
6. Back in the portal, on the same OAuth2 page, under **Redirects**, press **Add Redirect**, type
   `http://127.0.0.1` and press **Save Changes** at the bottom. LibreShard never opens this
   address, but some applications need a redirect before Discord gives them access.
7. In LibreShard, press **Save**.

## 3. Authorize it

1. With Discord open, press **Authorize** in **Settings → Discord**.
2. Discord shows a prompt with your application's name. It asks to read and change your voice
   settings. Press **Authorize**.
3. LibreShard then says **Connected**.

You only do this once. LibreShard renews its access by itself every few days. If you don't use
LibreShard for a long time, or you revoke the access in Discord, Settings asks you to authorize
it again.

## 4. Use it on a button

In LibreShard, open the shard's **Actions** window (or the shard editor), press **System…** on an
action and pick **Mute in Discord** or **Deafen in Discord**. A shard may also bring them as
defaults (`{ "builtin": "discord-mute" }` and `{ "builtin": "discord-deafen" }`).

- **Mute** mutes your microphone in Discord, or unmutes it. If you're deafened, it also turns
  deafen off, like the microphone button in Discord.
- **Deafen** turns your sound and microphone off in Discord, or back on.
- Changes stay when LibreShard closes. Discord doesn't undo them.

If Discord isn't open, the tablet says so. LibreShard connects again on its own when Discord opens,
within about half a minute.

## What LibreShard keeps and sends

- It keeps the Client ID, the Client Secret and its access on this PC only, in `discord.json` in
  its data folder. The secret and the access are encrypted with the system's protection:
  Windows (DPAPI) or macOS (the Keychain). On Linux they're encrypted when a keyring is available.
  They never go into backups or logs, and never reach tablets or shards.
- It talks to Discord through the Discord app on this PC. It connects to `discord.com` only to get
  its access after you authorize it, and to renew that access. Those requests send your
  application's ID and secret, and nothing about you.
- Discord tells every program that connects which account is signed in. LibreShard doesn't keep
  or log it.

## Stop using it

- In LibreShard, press **Forget** in **Settings → Discord**. This deletes the ID, the secret and
  the access from this PC.
- In Discord, open **User Settings → Authorized Apps** and remove your application to revoke its
  access.
- To get rid of the application itself, delete it in the Developer Portal: your application →
  **General Information** → **Delete App**.

## Problems

- **"Discord isn't open"** while it is: Discord may be running as administrator while
  LibreShard isn't, or the other way round. Run both the same way. On Linux, Discord installed
  with Flatpak or Snap works too.
- **"discord.com refused the Client Secret"**: the secret was reset, or copied wrong. Press
  **Forget**, reset the secret in the portal, and save the ID and the new secret again.
- **The prompt doesn't show up**: bring Discord to the front. The prompt waits for three minutes.
- **"Discord didn't authorize it"**: you pressed Cancel in the prompt, or you made the
  application with a different Discord account than the one in the app.
