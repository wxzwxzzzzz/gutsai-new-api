# EdgeOne / Caddy 客户端 IP 识别

## 问题

EdgeOne 回源请求带有 `EO-Connecting-IP`。如果 Caddy 只配置
`CF-Connecting-IP`，Caddy 会把 EdgeOne 回源节点（当前现场出现过
`43.146.*`、`43.174.*`、`43.175.*`）当成客户端 IP，并把这个地址写入
`X-Forwarded-For` / `X-Real-IP`。New API 随后会把同一批回源地址记录到注册、审计和限流字段。

## 修复原则

1. Caddy 的 `client_ip_headers` 将 `EO-Connecting-IP` 放在
   `CF-Connecting-IP` 之前。
2. `trusted_proxies static` 只填写 EdgeOne 当前的**可信回源网段**和已使用的
   Cloudflare 网段，保留 `trusted_proxies_strict`。
3. 禁止使用 `0.0.0.0/0` 或 `::/0`，否则任何直连请求都可以伪造这两个请求头。
4. New API 容器仍只信任 Caddy 到容器的 Docker 网桥（现场为
   `TRUSTED_PROXIES=172.21.0.1/32`），不要把公网 CDN 网段直接塞进应用容器。

`deploy/edgeone/Caddyfile.global-options` 是当前现场的可复用快照。里面的
`43.146.0.0/16`、`43.174.0.0/16`、`43.175.0.0/16` 来自
2026-12-26 的 EdgeOne 回源观测，不应被当作永久官方清单；每次 EdgeOne
源站 ACL 或线路变更前，应从腾讯 EdgeOne 控制台/API 重新核对并替换。

## Caddy 站点反代要求

New API 的反代应继续明确覆盖客户端头，避免把客户端自带的伪造值透传给应用：

```caddyfile
reverse_proxy 127.0.0.1:13000 {
    header_up X-Forwarded-For {client_ip}
    header_up X-Real-IP {client_ip}
    header_up -CF-Connecting-IP
    header_up -EO-Connecting-IP
    header_up -Forwarded
}
```

## 上线前校验

```sh
./deploy/edgeone/verify-caddy.sh /etc/caddy/Caddyfile

# 先在 systemd 的同一环境中校验，避免 DNS provider 环境变量缺失导致误判：
set -a
. /etc/caddy/cloudflare.env
set +a
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

然后用一条真实 EdgeOne 请求检查 Caddy 日志：

- `remote_ip` 应为 EdgeOne 回源地址；
- `client_ip` 应为 `EO-Connecting-IP` 的真实用户地址；
- 反代到 New API 的 `X-Forwarded-For` / `X-Real-IP` 应与 `client_ip` 相同；
- 未经过可信代理的直连请求不能凭自带 `X-Forwarded-For` 改写客户端 IP。

该修复只影响后续请求的 IP 识别；已经写入数据库的历史错误 IP 不会自动重算。
