# PageFire 部署指南

把 PageFire 部署到你自己的 Linux 服务器,对外提供 `*.pagefire.yourdomain.com` 静态发布 + `mcp.pagefire.yourdomain.com` MCP 写入面。

> 本文全部使用占位符(`your-server-ip`、`yourdomain.com`、`pf_xxx` 等),请替换成你自己的值。**真实 IP 与凭证别提交进 git** —— 另存到仓库之外(密码管理器、私有笔记都行)。

## 架构一图

```
                          ┌─ *.pagefire.yourdomain.com ─┐  (只读静态面)
  公网 ── nginx(TLS) ──┤                              │→ 127.0.0.1:4000
        443             └─ mcp.pagefire.yourdomain.com ─┘  (MCP 写入面,Bearer 鉴权)
                                                          → 127.0.0.1:4100
  数据:/var/pagefire/{sites/<token_id>/<did>/, pagefire.db}
  代码:/opt/pagefire/{dist, node_modules, .env}
```

- **纯静态**,服务器侧绝不执行用户代码;用户 JS 只在访客浏览器跑。
- 两个内部端口都只绑 `127.0.0.1`,只能经 nginx 出去。
- 每个部署挂在**独立子域名根**,HTML/zip 里的绝对路径 `/css/x.css` 天然正确。

## 前置要求

- 一台 Linux 服务器(本指南以 RHEL 系 / Alibaba Cloud Linux 为例,用 `dnf`;Debian 系把 `dnf` 换成 `apt`)
- 一个你能改 DNS 的域名(本文以阿里云 DNS 为例做 DNS-01 自动签发)
- Node.js ≥ 20、pnpm、nginx、git
- 内存紧张的小机器请给 PM2 设 `--max-memory-restart`(见下)

```bash
# Node 20 + pnpm(示例)
curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
dnf install -y nodejs nginx git
npm i -g pnpm pm2
```

## 1. DNS:一条泛解析

给 PageFire 用的所有子域名(`<did>-<space_id>.pagefire`、`mcp.pagefire`)都被一条泛解析覆盖:

```
类型   主机记录            记录值
A      *.pagefire          your-server-ip
```

`mcp.pagefire.yourdomain.com` 也被这条 `*.pagefire` 覆盖,无需单独加。

## 2. 通配证书(acme.sh + 阿里云 DNS-01)

通配证书 `*.pagefire.yourdomain.com` 用 acme.sh 的 `dns_ali`(阿里云 DNS API,需 RAM 子账号 AccessKey)自动签发与续期:

```bash
curl https://get.acme.sh | sh -s email=you@example.com
export Ali_Key="your-ram-accesskey-id"
export Ali_Secret="your-ram-accesskey-secret"

~/.acme.sh/acme.sh --issue --dns dns_ali -d 'pagefire.yourdomain.com' -d '*.pagefire.yourdomain.com'

# 安装到一个固定路径,reloadcmd 让 nginx 续期后自动加载
mkdir -p /etc/letsencrypt/pagefire
~/.acme.sh/acme.sh --install-cert -d 'pagefire.yourdomain.com' \
  --fullchain-file /etc/letsencrypt/pagefire/fullchain.pem \
  --key-file      /etc/letsencrypt/pagefire/key.pem \
  --reloadcmd     'nginx -s reload'
```

acme.sh 会自己装好 cron,到期自动续期。

## 3. 部署代码

代码与数据分离:代码在 `/opt/pagefire`,数据在 `/var/pagefire`。

```bash
git clone https://github.com/bradyliuY/page-fire.git /opt/pagefire
cd /opt/pagefire
pnpm install
pnpm build              # tsc → dist/

mkdir -p /var/pagefire/sites
```

## 4. 环境变量

```bash
cp .env.example /opt/pagefire/.env
```

按需修改 `/opt/pagefire/.env`:

| 变量 | 说明 | 生产示例 |
|------|------|----------|
| `PAGEFIRE_DB` | SQLite 路径 | `/var/pagefire/pagefire.db` |
| `PAGEFIRE_SITES` | 静态文件目录 | `/var/pagefire/sites` |
| `PAGEFIRE_HTTP_HOST` | 绑定地址 | `127.0.0.1` |
| `PAGEFIRE_HTTP_PORT` | 静态服务端口 | `4000` |
| `PAGEFIRE_MCP_PORT` | MCP 端口 | `4100` |
| `PAGEFIRE_BASE_DOMAIN` | 基础域名 | `pagefire.yourdomain.com` |
| `PAGEFIRE_RATE_LIMIT` | 每分钟请求上限(每 token,单进程) | `20` |
| `PAGEFIRE_TOKEN_ENC_KEY` | 加密密钥,64 位 hex —— **必须改**,见下 | `openssl rand -hex 32` 的输出 |
| `PAGEFIRE_REQUIRE_INVITE` | 注册是否要邀请码 | `false`(开放注册) |
| `PAGEFIRE_MCP_CONFIG_DOWNLOAD` | 控制台「下载 mcp.json」(内嵌完整 token),设 `false` 关闭 | 默认开启 |

> SQLite 开 WAL,支持 MCP / HTTP / CLI 多连接读写;数据库会在首次启动时自动建表。

### ⚠️ `PAGEFIRE_TOKEN_ENC_KEY` 必须自己生成

这个密钥有两个用途:

1. 加密存储 `pf_` 密钥(AES-256-GCM);
2. 派生**口令保护部署**的 HMAC 签名密钥。

第 2 点意味着:**用缺省值或公开值上线,等于没上口令保护** —— 密钥是公开可算的,任何人都能伪造 `pf_auth` cookie,直接进你所有设了口令的页面。

```bash
# 生成一个,写进 /opt/pagefire/.env
openssl rand -hex 32
```

注意密钥长度必须**恰好 32 字节(64 位 hex)**,否则启动时加密会抛错。

> 已经上线、且当初没设这个变量的实例:补上密钥后,**此前发出的口令 cookie 会全部失效**(签名对不上),访客需重新输入口令 —— 这是预期行为,不是故障。

## 5. 创建第一个 Token(CLI)

```bash
cd /opt/pagefire
node dist/cli/index.js token create --slug myspace --label "我的空间"
# 输出 pf_xxx 密钥 + space_id,密钥只显示一次,妥善保存
node dist/cli/index.js token list
```

（也可以不在这里建:启动后在 Web 控制台 `https://pagefire.yourdomain.com` 注册账号自助创建。)

## 6. nginx:追加两个 server 块

如果你这台机器已经在跑 nginx(PageFire 的设计就是与现有服务共存),**只往现有 nginx 追加** server 块,不要动别人的配置。TLS 在 nginx 终止,反代到本地 4000 / 4100。

```nginx
# ── 静态发布面:所有 *.pagefire 子域名 → 4000 ──
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name *.pagefire.yourdomain.com pagefire.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/pagefire/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/pagefire/key.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;

    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

# ── MCP 写入面:mcp.pagefire → 4100(Bearer 鉴权在应用层做) ──
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name mcp.pagefire.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/pagefire/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/pagefire/key.pem;

    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:4100;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
        proxy_set_header Connection "";       # 支持 Streamable HTTP(SSE)
        proxy_read_timeout 3600s;
    }
}

# 80 → 443 跳转(可选)
server {
    listen 80;
    server_name *.pagefire.yourdomain.com pagefire.yourdomain.com mcp.pagefire.yourdomain.com;
    return 301 https://$host$request_uri;
}
```

```bash
nginx -t && nginx -s reload
```

## 7. 启动(PM2)

```bash
cd /opt/pagefire
pm2 start dist/index.js --name pagefire --max-memory-restart 200M
pm2 save
pm2 startup     # 跟随系统开机,按提示执行它打印的命令
```

`pnpm start`(= `node dist/index.js`)会在同一进程并行启动 MCP(4100)+ 静态面(4000)。

## 8. 验证

```bash
# 本机健康检查
curl -s http://127.0.0.1:4000/healthz   # → ok
curl -s http://127.0.0.1:4100/healthz   # → ok

# 公网:用 token 调一次 MCP（应返回工具列表）
curl -s https://mcp.pagefire.yourdomain.com/mcp \
  -H "Authorization: Bearer pf_xxx" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

浏览器打开 `https://pagefire.yourdomain.com` 看到控制台首页即成功。

## 9. 备份(强烈建议)

PageFire 的数据全在 `/var/pagefire`(`sites/` + `pagefire.db`)。务必配一个定时备份,避免误删 / 损坏后无法恢复。

仓库自带可直接用的 [`scripts/backup.sh`](../scripts/backup.sh),做法:

- **数据库**用 SQLite 在线备份 API 取一致快照 —— WAL 下服务仍在写,直接 `cp` 会拿到撕裂的库
- **静态文件**用 `rsync --link-dest` 增量:未变的文件与上一份备份共享 inode,所以每份备份都是完整可读的目录树,却几乎不额外占空间
- 保留最近 14 份,自动轮转

安装:

```bash
cp scripts/backup.sh /opt/pagefire/scripts/backup.sh
chmod +x /opt/pagefire/scripts/backup.sh

# 加到 crontab:每天 03:37 跑一次,日志写到 /var/log/pagefire-backup.log
37 3 * * * /opt/pagefire/scripts/backup.sh >> /var/log/pagefire-backup.log 2>&1
```

路径默认取上文那两个目录,可用 `PAGEFIRE_DB` / `PAGEFIRE_SITES` / `PAGEFIRE_BACKUP_DIR` / `PAGEFIRE_BACKUP_KEEP` 覆盖(见脚本头部注释)。

> **没验证过的备份不算备份。** 至少手动演练一次恢复:从某份备份里把数据库与 `sites/` 拷回 `/var/pagefire` 再起服务,确认页面真的打得开。

## 升级

```bash
cd /opt/pagefire
git pull
pnpm install
pnpm build
pm2 restart pagefire
```

数据库会在启动时自动迁移;`/var/pagefire` 不受升级影响。

## 接入 MCP 客户端

部署完成后,把 token 填进 MCP 客户端,见 [docs/MCP_GUIDE.md](MCP_GUIDE.md)(支持 HTTP 直连 / stdio 桥接 / `pagefire-mcp` npm 包三种接法)。

## 自定义域名与托管证书(可选功能)

PageFire 支持用户把自己的域名(如 `www.customer.example`)绑定到自己的站点:平台验证所有权与解析后,自动申请、部署、续期证书。实现见 `src/domains/`,设计方案见 [`plans/custom-domain-and-managed-tls.md`](plans/custom-domain-and-managed-tls.md)。

### 工作方式

- nginx 仍是 TLS 终止方;PageFire 只做「域名 → 站点」映射。每个自定义域名一份独立 nginx 配置(`<NGINX_CONF_DIR>/<域名>.conf`,由 PageFire 的证书任务生成、检查、原子发布,失败自动回退上一份)。
- 证书由内置任务执行器签发(HTTP-01):签发前**先发布该域名的纯 ACME :80 server 块**(精确 server_name 优先于任何 default_server),challenge 由它直接服务,不经过 PageFire 路由、不受任何站点口令保护影响;签发成功后再发布完整 HTTPS 配置。签发、续期、解绑清理全部由单进程内的持久化任务队列串行执行,重启自动恢复。
- 用户流程:控制台选站点 → 填域名 → 在自己的 DNS 服务商加一条 CNAME(指向接入目标)加一条 TXT(所有权验证)→ 点「检测」→ 验证与解析都通过后自动排队签发,几分钟内生效。
- 续期:证书到期前 `PAGEFIRE_CERT_RENEW_DAYS` 天自动续;失败退避重试,**旧证书与旧配置保持不动,站点持续可访问**,后台显示失败原因。
- 解绑/删站:立即停止路由,任务队列撤下该域名的 nginx 配置并按保留策略删除私钥。

### 启用前,运维需要准备(一次性)

1. **接入目标域名**:选一个子域名(如 `custom.pagefire.yourdomain.com`)作为用户 CNAME 的指向。它必须真实配置并能到达 PageFire 入口——最简单的做法是在 nginx 追加一个 server 块把它反代到 4000,并给它配好证书(可复用泛解析证书)。
2. **nginx 配置发布目录**:PageFire 会对每个域名在这里写 `<域名>.conf`。在主 nginx 配置里加**一行 include**(只做加法,不改现有配置):

   ```nginx
   # http {} 块内追加:
   include /var/pagefire/nginx-domains/*.conf;
   ```

3. **80 端口可达**:HTTP-01 验证要求公网 80 端口能到达该 nginx。每份生成的配置自带 `/.well-known/acme-challenge/` 的 webroot location 与 80→443 跳转。
4. **检查与 reload 命令**:PageFire 发布配置前会用你给定的命令模板做 `nginx -t` 类检查,reload 成功后才算部署(命令经参数数组执行,不经过 shell;`{conf}` 占位符会被替换为配置目录)。
5. **容器化 nginx 的路径双视图**:若 nginx 跑在容器里、共享目录在容器内挂载为不同路径,PageFire 写文件用的宿主机路径(`PAGEFIRE_CERT_DIR`/`PAGEFIRE_ACME_WEBROOT`)与 conf 文本里嵌入的容器内路径(`PAGEFIRE_NGINX_CERT_DIR`/`PAGEFIRE_NGINX_ACME_WEBROOT`)是**两个值**,都要配。同机直装(非容器)时后两者留空即可。

### 环境变量

| 变量 | 说明 | 生产示例 |
|------|------|----------|
| `PAGEFIRE_CUSTOM_DOMAINS` | 总开关,默认关 | `true` |
| `PAGEFIRE_CUSTOM_DOMAIN_TARGET` | 用户 CNAME 的接入目标 | `custom.pagefire.yourdomain.com` |
| `PAGEFIRE_CERT_DIR` | 每域名证书目录 | `/var/pagefire/certs` |
| `PAGEFIRE_ACME_WEBROOT` | HTTP-01 验证 webroot | `/var/pagefire/acme-webroot` |
| `PAGEFIRE_CERT_EXECUTOR` | `dry-run`(模拟签发,默认)或 `acme`(acme.sh) | `acme` |
| `PAGEFIRE_ACME_CA` | acme.sh 的 `--server` 别名 | `letsencrypt`(先验证用 `letsencrypt_test`) |
| `PAGEFIRE_ACME_HOME` | acme.sh 状态目录 | `/opt/pagefire/.acme.sh`(留空用默认) |
| `PAGEFIRE_NGINX_CONF_DIR` | 每域名 nginx 配置发布目录 | `/var/pagefire/nginx-domains` |
| `PAGEFIRE_NGINX_CHECK_CMD` | 配置检查命令模板 | `nginx -t` |
| `PAGEFIRE_NGINX_RELOAD_CMD` | reload 命令模板 | `nginx -s reload` |
| `PAGEFIRE_NGINX_CERT_DIR` | 共享证书目录在 **nginx 眼里**的路径(conf 文本嵌入值);留空 = 同 `PAGEFIRE_CERT_DIR` | `/certs` |
| `PAGEFIRE_NGINX_ACME_WEBROOT` | webroot 在 **nginx 眼里**的路径;留空 = 同 `PAGEFIRE_ACME_WEBROOT` | `/webroot` |
| `PAGEFIRE_CERT_RENEW_DAYS` | 到期前多少天续期 | `30` |

> acme.sh 需已安装(`curl https://get.acme.sh | sh`)且在 PATH 里;它会以 HTTP-01 方式签发,**不读取任何 DNS API 凭据**。

### 启用步骤与验证

> **启用前的前置条件**:绑定配额按**所有状态**的绑定行计数(`src/domains/service.ts` 的 `countCustomDomainsByUser`),而过期清理只覆盖证书 —— 没有任何任务回收「验证一直不通过」的 `pending` 绑定;用户绑了域名却不配 DNS,名额就永久少一个。启用前先给 pending 绑定加过期回收(例如定时清理超过 N 天未通过验证的行),或确认可接受这个损耗。

```bash
# 1. 配置 .env(上面的表),先把 CA 指到 staging 验证全链路
# 2. 重启服务(pm2 restart pagefire),证书任务 worker 随之启动
# 3. 用测试域名走一遍:控制台绑定 → 加 DNS 记录 → 检测 → 等签发
# 4. 核对产物:
ls /var/pagefire/nginx-domains/          # 出现 <域名>.conf
ls /var/pagefire/certs/<域名>/           # fullchain.pem + privkey.pem(权限 600 更佳)
nginx -t                                 # PageFire 已自己检查过,这里可再人工复核
# 5. 外部探测(签发成功 ≠ 上线成功):
curl -sI https://www.customer.example/ | head -1     # → HTTP/2 200
openssl s_client -connect www.customer.example:443 -servername www.customer.example </dev/null 2>/dev/null | openssl x509 -noout -subject -dates
# 6. staging 全链路通过后,切 PAGEFIRE_ACME_CA=letsencrypt 再走一遍正式域名
```

### 回退

- **关闭功能**: `.env` 里 `PAGEFIRE_CUSTOM_DOMAINS=false` → `pm2 restart pagefire`。用户绑定不再生效(路由立即 404),但已发布的 nginx 配置与证书文件留在原地,可手动清理或保留。
- **撤下某个域名**: 让用户在后台解绑,或手动删除 `<NGINX_CONF_DIR>/<域名>.conf` 后 `nginx -s reload`。
- **签发故障**: 任务按 1h/4h/12h/24h 退避自动重试;期间旧证书继续服务。连续失败会在后台显示错误码,可用「重试」手动再排队。
- **完全回滚**: 删掉 nginx 里的 include 行 + reload,再关闭功能开关。数据库新增的 `custom_domains` / `cert_tasks` 表不影响其它功能,无需迁移回去。
