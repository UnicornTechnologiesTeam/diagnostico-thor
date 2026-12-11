#!/usr/bin/env bash
# actualizaciones.sh — ¿Está al día el sistema de thor? NO instala ni reinicia nada.
#
# Revisa:
#   1. SISTEMA      versión de Ubuntu, kernel y desde cuándo está encendido.
#   2. CATÁLOGO     refresca la lista de versiones (apt-get update; no instala).
#   3. PAQUETES     qué se puede instalar hoy y qué está retenido (y por qué).
#   4. UBUNTU PRO   parches que solo salen con suscripción.
#   5. REINICIO     si quedó un reinicio pendiente.
#   6. SERVICIOS    si todo volvió a arrancar.
#   7. VEREDICTO    AL DIA / PENDIENTE / NO SE PUDO COMPROBAR.
#
# Solo mira paquetes del sistema (incluido Docker). No revisa las dependencias
# de npm ni el código de LexChains.
# Uso: sudo bash actualizaciones.sh [--ayuda]
# Sale con 0 (al día), 1 (hay pendientes) o 2 (no se pudo comprobar).

set -u
export LC_ALL=C

REFRESCAR=1
GUARDAR=1
SERVICIOS="pm2-root nginx mysql docker"
REINICIO_FLAG="${REINICIO_FLAG:-/var/run/reboot-required}"
BOOT_DIR="${BOOT_DIR:-/boot}"
DIR="$(cd "$(dirname "$0")" && pwd)"

for a in "$@"; do
  case "$a" in
    --sin-refrescar) REFRESCAR=0 ;;
    --sin-guardar) GUARDAR=0 ;;
    --ayuda|-h|--help)
      cat <<'AYUDA'
sudo bash actualizaciones.sh [opciones]
  --sin-refrescar   no corre apt-get update (usa la lista que ya había)
  --sin-guardar     no guarda copia en reportes/
Sale con 0 (al día), 1 (hay pendientes) o 2 (no se pudo comprobar).
AYUDA
      exit 0 ;;
    *) echo "Opción desconocida: $a (usa --ayuda)"; exit 2 ;;
  esac
done

if [ "$GUARDAR" = 1 ]; then
  mkdir -p "$DIR/reportes"
  LOG="$DIR/reportes/actualizaciones-$(date +%F-%H%M).log"
  exec > >(tee -a "$LOG") 2>&1
fi

PENDIENTES=()   # cosas que se pueden y se deben resolver
NOTAS=()        # cosas que seguirán saliendo y no son un descuido
SIN_COMPROBAR=()

titulo() { printf '\n==================== %s ====================\n' "$1"; }
linea() { printf '  [%-5s] %s\n' "$1" "$2"; }
tiene() { command -v "$1" >/dev/null 2>&1; }

echo "Reporte de actualizaciones — $(hostname) — $(date '+%Y-%m-%d %H:%M %Z')"

# ---------- 1. sistema ----------
titulo "1. SISTEMA"
if [ -r /etc/os-release ]; then
  echo "  Sistema:         $(. /etc/os-release; echo "${PRETTY_NAME:-desconocido}")"
fi
echo "  Kernel en uso:   $(uname -r)"
echo "  Encendido desde: $(uptime -s 2>/dev/null || echo 'desconocido')"

# ---------- 2. catálogo ----------
titulo "2. CATALOGO DE VERSIONES"
if ! tiene apt-get; then
  echo "  Este equipo no usa apt: el script es para thor (Ubuntu)."
  exit 2
fi
if [ "$REFRESCAR" = 1 ]; then
  SALIDA="$(apt-get update 2>&1)"; RC=$?
  if [ "$RC" != 0 ] || grep -qE 'Failed to fetch|^Err:|^E:' <<<"$SALIDA"; then
    linea FALLA "no se pudo refrescar la lista (¿sin sudo, sin red o repositorio caído?)"
    grep -E 'Failed to fetch|^Err:|^E:' <<<"$SALIDA" | head -5 | sed 's/^/          /'
    SIN_COMPROBAR+=("la lista de versiones no se pudo refrescar")
  else
    linea OK "lista refrescada ahora"
  fi
else
  linea AVISO "no se refrescó (--sin-refrescar): el resultado puede estar viejo"
fi

# ---------- 3. paquetes ----------
titulo "3. PAQUETES"
SIMULA="$(apt-get -s upgrade 2>/dev/null)" || SIN_COMPROBAR+=("apt-get no pudo simular la actualización")
INSTALABLES="$(awk '$1=="Inst"{print $2}' <<<"$SIMULA" | sort -u)"
SEGURIDAD="$(awk '$1=="Inst" && /-security/{print $2}' <<<"$SIMULA" | sort -u)"
TODOS="$(apt list --upgradable 2>/dev/null | awk -F/ 'NF>1{print $1}' | sort -u)"
RETENIDOS="$(comm -23 <(printf '%s\n' "$TODOS") <(printf '%s\n' "$INSTALABLES") | sed '/^$/d')"
MANUALES="$(apt-mark showhold 2>/dev/null)"

cuenta() { sed '/^$/d' <<<"$1" | wc -l | tr -d ' '; }
N_INST="$(cuenta "$INSTALABLES")"
N_SEG="$(cuenta "$SEGURIDAD")"

if [ "$N_INST" = 0 ]; then
  linea OK "no hay paquetes por instalar con 'apt upgrade'"
else
  linea FALLA "$N_INST paquetes por instalar ($N_SEG de seguridad)"
  awk '$1=="Inst"{print "          " $2}' <<<"$SIMULA"
  PENDIENTES+=("$N_INST paquetes por instalar: sudo apt upgrade")
fi

for p in $RETENIDOS; do
  if grep -qx "$p" <<<"$MANUALES"; then
    linea FALLA "$p: bloqueado a mano (apt-mark hold)"
    PENDIENTES+=("$p está bloqueado a mano")
  elif apt-cache policy "$p" 2>/dev/null | grep -q 'phased'; then
    linea AVISO "$p: Ubuntu lo está entregando por fases, llegará solo"
    NOTAS+=("$p retenido por Ubuntu (entrega por fases)")
  else
    linea FALLA "$p: retenido (necesita cambiar otros paquetes)"
    PENDIENTES+=("$p retenido: sudo apt install --only-upgrade $p")
  fi
done

# ---------- 4. Ubuntu Pro ----------
titulo "4. UBUNTU PRO (ESM)"
ESM=""
if tiene pro && tiene node; then
  ESM="$(pro security-status --format json 2>/dev/null | node -e '
const datos = JSON.parse(require("fs").readFileSync(0, "utf8"));
const nombres = datos.packages
  .filter(p => String(p.service_name || "").startsWith("esm"))
  .map(p => p.package);
console.log(["OK", ...[...new Set(nombres)].sort()].join("\n"));
' 2>/dev/null)"
fi
if [ "$(head -1 <<<"$ESM")" != "OK" ]; then
  linea AVISO "no se pudo consultar (comando 'pro security-status')"
  NOTAS+=("no se revisaron los parches de Ubuntu Pro")
else
  LISTA="$(tail -n +2 <<<"$ESM" | sed '/^$/d')"
  if [ -z "$LISTA" ]; then
    linea OK "sin parches pendientes de Ubuntu Pro"
  else
    N_ESM="$(cuenta "$LISTA")"
    linea AVISO "$N_ESM paquetes tienen parche solo con suscripción Ubuntu Pro:"
    sed 's/^/          /' <<<"$LISTA"
    NOTAS+=("$N_ESM paquetes requieren Ubuntu Pro (lo decide TI)")
  fi
fi

# ---------- 5. reinicio ----------
titulo "5. REINICIO"
NUEVO="$(ls "$BOOT_DIR"/vmlinuz-* 2>/dev/null | sed 's#.*/vmlinuz-##' | sort -V | tail -1)"
if [ -f "$REINICIO_FLAG" ]; then
  linea FALLA "el sistema pide reinicio"
  PENDIENTES+=("reiniciar el servidor")
elif [ -n "$NUEVO" ] && [ "$NUEVO" != "$(uname -r)" ]; then
  linea FALLA "hay un kernel instalado ($NUEVO) distinto al que está en uso"
  PENDIENTES+=("reiniciar el servidor para usar el kernel $NUEVO")
else
  linea OK "no hay reinicio pendiente"
fi

# ---------- 6. servicios ----------
titulo "6. SERVICIOS"
if tiene systemctl; then
  for s in $SERVICIOS; do
    if ! systemctl cat "$s" >/dev/null 2>&1; then
      linea AVISO "$s: no está instalado como servicio"
      continue
    fi
    ACT="$(systemctl is-active "$s" 2>/dev/null)"
    ARR="$(systemctl is-enabled "$s" 2>/dev/null)"
    if [ "$ACT" = active ] && [ "$ARR" = enabled ]; then
      linea OK "$s: activo y arranca solo"
    else
      linea FALLA "$s: $ACT / $ARR"
      PENDIENTES+=("revisar el servicio $s ($ACT / $ARR)")
    fi
  done
fi
if tiene pm2 && tiene node; then
  PM2="$(pm2 jlist 2>/dev/null | node -e '
const texto = require("fs").readFileSync(0, "utf8");
const inicio = texto.indexOf("[{");
const apps = inicio >= 0 ? JSON.parse(texto.slice(inicio)) : [];
const caidas = apps.filter(a => a.pm2_env.status !== "online").map(a => a.name);
console.log(apps.length, apps.length - caidas.length, caidas.join(","));
' 2>/dev/null)"
  read -r TOTAL ARRIBA CAIDAS <<<"${PM2:-0 0}"
  if [ "${TOTAL:-0}" = 0 ]; then
    linea AVISO "pm2 no muestra aplicaciones para este usuario"
  elif [ "$TOTAL" = "$ARRIBA" ]; then
    linea OK "pm2: $ARRIBA de $TOTAL aplicaciones online"
  else
    linea FALLA "pm2: $ARRIBA de $TOTAL online. Caídas: $CAIDAS"
    PENDIENTES+=("aplicaciones de pm2 caídas: $CAIDAS")
  fi
fi
tiene docker && echo "  $(docker --version 2>/dev/null)"
tiene node && echo "  node $(node -v 2>/dev/null)"

# ---------- 7. veredicto ----------
titulo "7. VEREDICTO"
if [ "${#SIN_COMPROBAR[@]}" -gt 0 ]; then
  echo "  NO SE PUDO COMPROBAR"
  printf '   - %s\n' "${SIN_COMPROBAR[@]}"
  CODIGO=2
elif [ "${#PENDIENTES[@]}" -gt 0 ]; then
  echo "  PENDIENTE"
  printf '   - %s\n' "${PENDIENTES[@]}"
  CODIGO=1
else
  echo "  AL DIA: no queda nada por instalar ni por reiniciar."
  CODIGO=0
fi
if [ "${#NOTAS[@]}" -gt 0 ]; then
  echo "  Aclaraciones:"
  printf '   - %s\n' "${NOTAS[@]}"
fi
echo "  (Paquetes del sistema. No incluye dependencias de npm ni código de LexChains.)"
[ "$GUARDAR" = 1 ] && echo "  Copia guardada en: $LOG"
exit "$CODIGO"
