# The shop on Amazon Lightsail

One Ubuntu server runs everything:

| Address | What |
|---|---|
| `prahardrones.in` | The front page (`website/public`) |
| `shop.prahardrones.in` | The shop, closed with a password until `sudo shop open` |
| `admin.prahardrones.in` | The admin panel |

## 1. Create the server
1. Open the Lightsail console and choose **Create instance**.
2. Region **Mumbai (ap-south-1)**, platform **Linux/Unix**, **OS Only**, **Ubuntu 24.04 LTS**.
3. Choose the plan with **2 GB** of memory and a public IPv4 address. Check the price that is shown.
4. Turn on **automatic snapshots** if it is offered (a small extra charge): the shop's own backups are on the same server.
5. Name it `prahar-shop` and create it.
6. On its **Networking** tab, create a **static IP** and attach it to the server.
7. There, under **IPv4 firewall**, add the rule **HTTPS** (TCP 443). HTTP (80) and SSH (22) are there already.

## 2. Point the domain to it (GoDaddy, DNS)

| Type | Name | Value |
|---|---|---|
| A | `@` (edit the "Parked" one) | the static IP |
| A | `shop` | the static IP |
| A | `admin` | the static IP |
| CNAME | `www` | `prahardrones.in` |

Leave the `_domainkey`, `_dmarc` and `NS` records alone: the emails need them.

## 3. Install
On the server's page choose **Connect using SSH**. Then, one after another:

```bash
sudo git clone https://github.com/yASHSAINii/E-com /opt/shop
```

```bash
sudo bash /opt/shop/deploy/setup.sh prahardrones.in
```

It asks for the Amazon SES key of `shop-mailer`. Paste it only there: never into a chat, a screenshot or a file of the project.
At the end it shows the name and password for looking into the closed shop. Then create the first admin. While SES is still in the
sandbox, use an address that is verified there:

```bash
sudo shop admin you@example.com First Last
```

## 4. Every day

```bash
sudo shop help
```

- **New version:** `sudo shop update`. It makes a backup first.
- **Keys** (Cashfree, WhatsApp): `sudo shop settings`. Save with Ctrl+O and Enter, leave with Ctrl+X.
- **Open the shop:** `sudo shop open`, only after real payments work and SES has given production access.
- **Backups:** every night at 3:00 Indian time in `/var/backups/shop`, kept for 14 days. They contain customer data and keys.

The database starts empty: no demo products, and nothing from your own computer.

## Restoring a backup
This replaces the data in the shop with the backup. Use the name of your file:

```bash
sudo systemctl stop shop-api shop-worker
```

```bash
sudo cat /var/backups/shop/NAME.dump | sudo -u postgres pg_restore --clean --if-exists --single-transaction -d shop
```

```bash
sudo systemctl start shop-api shop-worker
```

The `.files.tar.gz` next to it holds the pictures and settings: `sudo tar -xzf /var/backups/shop/NAME.files.tar.gz -C /`.
