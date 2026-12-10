# syntax=docker/dockerfile:1.7
# ============================================================================
# platform-hello — multi-stage, distroless, non-root (docs/10 §6).
# Go static binary -> distroless-static:nonroot. No shell / no package manager
# in the runtime layer; read-only root FS at runtime (enforced by the chart).
# Base images MUST be pinned by digest and mirrored to ECR before deploy
# (docs/10 §6 "no pulling unverified public images at deploy time") — the
# :nonroot tags below are placeholders for the ECR-mirrored digest pins.
# ============================================================================

# ---- build stage ----------------------------------------------------------
# The toolchain is pinned to a PATCH release on purpose. Trivy scans the Go
# stdlib compiled into the static binary, so the builder image — not the `go`
# directive in go.mod — is what decides whether the stdlib CVE class is clear.
# 1.26.12 is the current 1.26 patch (go.dev/dl); go.mod asks for a minimum of
# 1.26.5, which this satisfies, and no module version moves, so go.sum is
# unaffected. Bump this line whenever Go ships a patch release.
#
# This is the second time that instruction has had to be followed, and the
# scan is how it was noticed both times: with 1.26.11 pinned, Trivy began
# failing the container job on CRITICAL/HIGH findings against the stdlib
# compiled into the static binary. Nothing in this repository changed to cause
# it — a patch release landed and the pin stayed where it was. `ignore-unfixed:
# true` means only advisories that HAVE a fix can block, so a failure here
# always has exactly this shape: a newer patch exists and is not pinned yet.
FROM golang:1.26.12 AS build
WORKDIR /src

# Cache module downloads separately from source for fast rebuilds.
COPY go.mod go.sum* ./
RUN go mod download

COPY . .

# CGO off => fully static binary that runs on scratch/distroless-static.
# -trimpath + no symbol table for a smaller, more reproducible artifact.
ARG APP_VERSION=0.1.0
ENV CGO_ENABLED=0 GOOS=linux
RUN go build -trimpath -ldflags="-s -w -X main.version=${APP_VERSION}" -o /out/platform-hello .

# ---- runtime stage --------------------------------------------------------
# distroless-static:nonroot ships as uid/gid 65532 with no shell.
# Debian 13, not 12. The first real Trivy scan of this image reported four
# fixed Debian advisories against the debian12 base — tzdata 2026b (fixed in
# 2026c/2026e/2026f) and ca-certificates 20250419~deb12u1 (fixed in u2) — and
# with `ignore-unfixed: true` a fixed advisory blocks. debian12 is in LTS and
# its distroless rebuild lags; debian13 is current stable and carries the newer
# packages. distroless/static holds only a CA bundle, tzdata and the nonroot
# passwd entry, and the binary is CGO_ENABLED=0 static, so nothing links
# against the base - uid/gid 65532 is identical on both.
FROM gcr.io/distroless/static-debian13:nonroot AS runtime

# OCI provenance labels (SBOM + cosign signature attached in CI, docs/10 §3/§6).
LABEL org.opencontainers.image.title="platform-hello" \
      org.opencontainers.image.description="NEXUS P0.1 walking-skeleton pipeline canary" \
      org.opencontainers.image.source="https://github.com/nexus/monorepo" \
      org.opencontainers.image.vendor="NEXUS Platform Engineering"

WORKDIR /
COPY --from=build /out/platform-hello /platform-hello

# 65532 = distroless "nonroot". Belt-and-suspenders with the chart's
# runAsNonRoot / runAsUser (docs/10 §5 admission).
USER 65532:65532

EXPOSE 8080 9090
ENTRYPOINT ["/platform-hello"]
