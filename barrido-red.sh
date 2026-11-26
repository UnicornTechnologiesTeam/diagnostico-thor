#!/usr/bin/env bash
# barrido-red.sh — Barrido de red de thor (la Sergio). SOLO LECTURA.
#
# Revisa de una vez:
#   1. RED        IPs, ruta por defecto, DNS, proxy.
#   2. FIREWALL   ufw / iptables / nftables (resumen).
#   3. PUERTOS    qué escucha en el servidor y qué proceso de pm2 hay detrás.
#   4. SERVICIOS  los PORT= de cada .env: si escuchan y si responden por HTTP.
#   5. INTERNAS   a dónde apuntan los .env (Postgres, Mongo, RabbitMQ, Redis, pdf-api...):
#                 si thor llega a cada host:puerto. NUNCA imprime contraseñas.
#   6. FUENTES    si thor llega a cada sitio que consultan los bots y el API
#                 (DNS, conexión TCP al puerto y respuesta HTTPS).
#   7. RESUMEN    lo que falla y qué pedirle al TI.
#
# No cambia nada, no reinicia nada y no escanea rangos de red: solo prueba los destinos de la lista.
# Uso: bash barrido-red.sh [--ayuda]

set -u

BASE=/home/desarrollo
TMO=6            # segundos para DNS/TCP
HTTP_TMO=20      # segundos para la respuesta HTTPS
PAR=8            # pruebas de fuentes en paralelo
SOLO=""
GUARDAR=1
IP_PUBLICA=0
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
DIR="$(cd "$(dirname "$0")" && pwd)"

for a in "$@"; do
  case "$a" in
    --base=*) BASE="${a#*=}" ;;
    --timeout=*) TMO="${a#*=}" ;;
    --http-timeout=*) HTTP_TMO="${a#*=}" ;;
    --paralelo=*) PAR="${a#*=}" ;;
    --solo=*) SOLO="${a#*=}" ;;
    --sin-guardar) GUARDAR=0 ;;
    --ip-publica) IP_PUBLICA=1 ;;
    --ayuda|-h|--help)
      cat <<'AYUDA'
bash barrido-red.sh [opciones]
  --solo=red,firewall,puertos,servicios,internas,fuentes   solo esas secciones (separadas por coma)
  --base=/home/desarrollo    carpeta donde están los servicios con su .env
  --timeout=6                segundos para DNS y conexión TCP
  --http-timeout=20          segundos para la respuesta HTTPS de cada fuente
  --paralelo=8               cuántas fuentes se prueban a la vez
  --ip-publica               pregunta la IP pública de salida (a api.ipify.org)
  --sin-guardar              no guarda copia en reportes/
Termina con código 1 si hay alguna FALLA y 0 si no.
AYUDA
      exit 0 ;;
    *) echo "Opción desconocida: $a (usa --ayuda)"; exit 2 ;;
  esac
done

TMP="$(mktemp -d /tmp/barrido-red.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
RES="$TMP/resultados"; : > "$RES"

if [ "$GUARDAR" = 1 ]; then
  mkdir -p "$DIR/reportes"
  LOG="$DIR/reportes/barrido-red-$(date +%F-%H%M).log"
  exec > >(tee -a "$LOG") 2>&1
fi

quiere() { [ -z "$SOLO" ] || [[ ",$SOLO," == *",$1,"* ]]; }
titulo() { printf '\n==================== %s ====================\n' "$1"; }
# reg ESTADO SECCION DESTINO DETALLE  -> guarda para el resumen e imprime
reg() {
  printf '%s|%s|%s|%s\n' "$1" "$2" "$3" "$4" >> "$RES"
  printf '  [%-5s] %-58s %s\n' "$1" "$3" "$4"
}
tiene() { command -v "$1" >/dev/null 2>&1; }

# ---------- utilidades de red ----------
resolver() {  # host -> primera IPv4 (o el mismo si ya es IP); vacío si no resuelve
  local h="$1"
  if [[ "$h" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "$h"; return; fi
  timeout "$TMO" getent ahostsv4 "$h" 2>/dev/null | awk 'NR==1{print $1}'
}
tcp() {  # ip puerto -> OK | TIMEOUT | RECHAZADO
  timeout "$TMO" bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null
  case $? in 0) echo OK ;; 124) echo TIMEOUT ;; *) echo RECHAZADO ;; esac
}
explica_curl() {
  case "$1" in
    6) echo "no resuelve el nombre (DNS)";;
    7) echo "conexión rechazada";;
    28) echo "conecta pero no contesta a tiempo";;
    35|56) echo "falla en el saludo TLS o se cortó la conexión (firewall/inspección SSL o el sitio)";;
    51|58|60) echo "certificado no válido";;
    52) echo "el servidor no mandó respuesta";;
    *) echo "curl salió con código $1";;
  esac
}

echo "barrido-red.sh — $(date '+%F %T %Z') — host $(hostname) — usuario $(id -un)"
echo "Solo lectura. Base de servicios: $BASE"
[ "$(id -u)" != 0 ] && echo "AVISO: sin root no se ven los procesos de cada puerto ni el firewall completo."

# =====================================================================
if quiere red; then
  titulo "1. RED"
  echo "IPs del servidor:"
  if tiene ip; then ip -4 -o addr show | awk '{printf "  %-12s %s\n", $2, $4}'; else hostname -I | sed 's/^/  /'; fi
  echo "Ruta por defecto:"; ip route 2>/dev/null | grep '^default' | sed 's/^/  /' || echo "  (sin ip route)"
  echo "DNS (/etc/resolv.conf):"; grep -E '^\s*(nameserver|search)' /etc/resolv.conf 2>/dev/null | sed 's/^/  /'
  if tiene resolvectl; then resolvectl dns 2>/dev/null | grep -v '^\s*$' | head -5 | sed 's/^/  resolvectl: /'; fi
  echo "Entradas propias en /etc/hosts:"
  grep -vE '^\s*(#|$)|localhost|ip6-|::1' /etc/hosts 2>/dev/null | sed 's/^/  /' || true
  echo "Proxy en el entorno de este usuario:"
  env | grep -iE '^(https?|no|all)_proxy=' | sed -E 's#(://)[^@/]*@#\1***@#; s/^/  /' || true
  env | grep -qiE '^(https?|all)_proxy=' || echo "  (ninguno)"
  if [ "$IP_PUBLICA" = 1 ]; then
    ipp=$(curl -s --max-time 8 https://api.ipify.org || true)
    echo "IP pública de salida: ${ipp:-no se pudo consultar}"
  fi
  # DNS funciona?
  ipg=$(resolver www.google.com)
  if [ -n "$ipg" ]; then reg OK red "DNS (resuelve www.google.com)" "$ipg"; else reg FALLA red "DNS (resuelve www.google.com)" "el servidor no resuelve nombres"; fi
fi

# =====================================================================
if quiere firewall; then
  titulo "2. FIREWALL (resumen)"
  if tiene ufw; then echo "ufw:"; ufw status verbose 2>&1 | head -25 | sed 's/^/  /'; else echo "  ufw no instalado"; fi
  if tiene iptables; then
    echo "iptables (políticas y cuántas reglas):"
    iptables -S 2>/dev/null | grep '^-P' | sed 's/^/  /'
    echo "  reglas: $(iptables -S 2>/dev/null | grep -vc '^-P')"
    pol_out=$(iptables -S OUTPUT 2>/dev/null | awk '/^-P/{print $3}')
    [ "$pol_out" = "DROP" ] && reg AVISO firewall "iptables OUTPUT" "la salida está en DROP: solo sale lo que tenga regla"
  fi
  if tiene nft; then echo "  nftables: $(nft list ruleset 2>/dev/null | grep -c 'dport\|accept\|drop') líneas con reglas"; fi
  echo "  (El firewall de la universidad está fuera del servidor: lo que bloquee solo se ve en la sección 6.)"
fi

# ---------- mapa pid -> nombre de pm2 ----------
PM2MAP="$TMP/pm2map"; : > "$PM2MAP"
if tiene pm2 && tiene node; then
  pm2 jlist 2>/dev/null | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{
      const a=JSON.parse(s.slice(s.indexOf("[")));
      for(const p of a){const e=p.pm2_env||{};
        console.log([p.pid||0,p.name,e.status,e.restart_time,Math.round((p.monit&&p.monit.memory||0)/1048576)].join("|"));}
    }catch(e){}});' > "$PM2MAP" 2>/dev/null
fi
pm2nombre() { awk -F'|' -v p="$1" '$1==p{print $2; exit}' "$PM2MAP"; }

# =====================================================================
if quiere puertos; then
  titulo "3. PUERTOS QUE ESCUCHAN EN THOR"
  if tiene ss; then
    printf '  %-7s %-24s %-9s %s\n' "PUERTO" "DIRECCION" "ALCANCE" "PROCESO (pm2)"
    # el nombre del proceso puede traer espacios ("node /home/..."): se toma todo desde la columna 6
    ss -H -ltnp 2>/dev/null | awk '{l=$4; n=split(l,a,":"); port=a[n]; $1=$2=$3=$4=$5=""; sub(/^ +/,""); print port "\t" l "\t" $0}' \
      | sort -t$'\t' -k1,1n -u | while IFS=$'\t' read -r port local proc; do
      addr="${local%:*}"
      pid=$(echo "$proc" | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2)
      cmd=$(echo "$proc" | grep -oE '\(\("[^"]+"' | head -1 | sed -E 's/^\(\("//; s/"$//; s#^node /.*/##' | cut -c1-34)
      nombre=""; [ -n "${pid:-}" ] && nombre=$(pm2nombre "$pid")
      case "$addr" in 127.*|"[::1]") alc="local";; *) alc="EXPUESTO";; esac
      printf '  %-7s %-24s %-9s %s\n' "$port" "$addr" "$alc" "${nombre:-$cmd}${pid:+ (pid $pid)}"
    done
    echo "  EXPUESTO = escucha en todas las interfaces; que se vea desde fuera depende del firewall del TI."
    echo "  OJO: los puertos que publica Docker (docker-proxy) se saltan el ufw: ufw no los protege."
  else
    echo "  (no hay ss)"
  fi
  if [ -s "$PM2MAP" ]; then
    echo "Procesos de pm2:"
    printf '  %-26s %-9s %-10s %s\n' "NOMBRE" "ESTADO" "REINICIOS" "MEMORIA"
    while IFS='|' read -r pid name st rs mem; do
      printf '  %-26s %-9s %-10s %s MB\n' "$name" "$st" "$rs" "$mem"
      [ "$st" != "online" ] && reg FALLA puertos "pm2 $name" "estado $st"
    done < "$PM2MAP"
  fi
fi

# ---------- lectura de los .env (solo host:puerto; nunca valores) ----------
ENVS=()
for f in "$BASE"/*/.env; do [ -f "$f" ] && ENVS+=("$f"); done

# =====================================================================
if quiere servicios; then
  titulo "4. SERVICIOS LOCALES (PORT= de cada .env, más nginx)"
  LIST="$TMP/listen"; ss -H -ltn 2>/dev/null | awk '{print $4}' | sed 's/.*://' | sort -u > "$LIST"
  revisa_local() {  # nombre puerto
    local n="$1" p="$2" code
    if grep -qx "$p" "$LIST"; then
      code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$p/" 2>/dev/null)
      if [ "$code" = "000" ]; then reg AVISO servicios "$n :$p" "escucha, pero no responde por HTTP en 5 s"
      else reg OK servicios "$n :$p" "escucha y responde HTTP $code"; fi
    else
      reg FALLA servicios "$n :$p" "NO está escuchando (proceso caído o puerto distinto)"
    fi
  }
  revisa_local "nginx (http)" 80
  revisa_local "nginx (https)" 443
  PUERTOS_ENV="$TMP/puertos_env"; : > "$PUERTOS_ENV"
  for f in "${ENVS[@]}"; do
    svc=$(basename "$(dirname "$f")")
    p=$(grep -E '^\s*(export\s+)?PORT\s*=' "$f" | tail -1 | sed -E 's/^[^=]*=\s*//; s/["'"'"' ]//g; s/#.*//')
    if [[ "$p" =~ ^[0-9]+$ ]]; then revisa_local "$svc" "$p"; echo "$p|$svc" >> "$PUERTOS_ENV"; fi
  done
  # dos servicios con el mismo PORT en su .env: solo uno puede escuchar a la vez
  awk -F'|' '{u[$1]=(($1 in u)? u[$1]", ":"") $2; n[$1]++} END{for(p in n) if(n[p]>1) print p"|"u[p]}' "$PUERTOS_ENV" | sort | while IFS='|' read -r p us; do
    reg AVISO servicios "puerto $p repetido" "lo declaran varios .env: $us (solo uno puede escuchar; ¿alguno no corre como servicio?)"
  done
  [ ${#ENVS[@]} -eq 0 ] && echo "  No se encontraron .env en $BASE/*/.env (usa --base=...)"
fi

# =====================================================================
if quiere internas; then
  titulo "5. DEPENDENCIAS DE LOS .env (BD, colas, servicios)"
  DEP="$TMP/dep"; : > "$DEP"
  defpuerto() {
    case "$1" in
      postgres|postgresql) echo 5432;; mongodb) echo 27017;; amqp) echo 5672;; amqps) echo 5671;;
      redis) echo 6379;; rediss) echo 6380;; http|ws) echo 80;; https|wss) echo 443;; mysql) echo 3306;;
      smtp) echo 25;; *) echo "";;
    esac
  }
  anade_url() {  # url svc key : agrega host|puerto|svc:key (sin usuario ni clave)
    local u="$1" svc="$2" key="$3" sch rest hp h p
    [[ "$u" =~ ^([a-zA-Z][a-zA-Z0-9+.-]*)://(.*)$ ]] || return 0
    sch="${BASH_REMATCH[1],,}"; rest="${BASH_REMATCH[2]}"
    rest="${rest##*@}"                          # PRIMERO quita usuario:clave (todo hasta la última @)
    rest="${rest%%/*}"; rest="${rest%%\?*}"     # luego la ruta y los parámetros
    [[ "$sch" == "mongodb+srv" ]] && { echo "SRV|$rest|$svc:$key" >> "$DEP"; return 0; }
    local hosts; IFS=',' read -ra hosts <<< "$rest"     # varios hosts (replica set)
    for hp in "${hosts[@]}"; do
      h="${hp%%:*}"; p=""; [[ "$hp" == *:* ]] && p="${hp##*:}"
      [ -z "$p" ] && p=$(defpuerto "$sch")
      [[ -n "$h" && "$p" =~ ^[0-9]+$ ]] && echo "$h|$p|$svc:$key" >> "$DEP"
    done
    return 0
  }
  for f in "${ENVS[@]}"; do
    svc=$(basename "$(dirname "$f")")
    # 1) valores con esquema: esquema://[usuario:clave@]host[:puerto][,host2...]/...
    grep -E '^\s*(export\s+)?[A-Za-z0-9_]+\s*=' "$f" | while IFS= read -r line; do
      key=$(echo "$line" | sed -E 's/^\s*(export\s+)?([A-Za-z0-9_]+).*/\2/')
      val=$(echo "$line" | sed -E 's/^[^=]*=\s*//; s/^["'"'"']//; s/["'"'"']\s*(#.*)?$//')
      if [[ "$val" =~ ^[a-zA-Z][a-zA-Z0-9+.-]*:// ]]; then
        case "${val%%://*}" in
          http|https|HTTP|HTTPS|ws|wss)   # una lista de URL separadas por coma (p. ej. FRONTEND_URL)
            IFS=',' read -ra us <<< "$val"
            for u in "${us[@]}"; do anade_url "${u// /}" "$svc" "$key"; done ;;
          *) anade_url "$val" "$svc" "$key" ;;
        esac
      elif [[ "$key" == *_HOST ]] && [ -n "$val" ] && [[ "$val" != *://* ]]; then
        pre="${key%_HOST}"
        p=$(grep -E "^\s*(export\s+)?${pre}_PORT\s*=" "$f" | tail -1 | sed -E 's/^[^=]*=\s*//; s/["'"'"' ]//g')
        if [ -z "$p" ]; then
          case "$pre" in *RABBIT*) p=5672;; *MONGO*) p=27017;; *REDIS*) p=6379;; *POSTGRES*|*DB*|*DATABASE*) p=5432;; *SMTP*|*MAIL*) p=587;; esac
        fi
        h="${val%%:*}"
        [[ -n "$h" && "${p:-}" =~ ^[0-9]+$ ]] && echo "$h|$p|$svc:$key" >> "$DEP"
      fi
    done
  done
  if [ ! -s "$DEP" ]; then
    echo "  No se encontraron destinos en los .env de $BASE"
  else
    # agrupa por host:puerto y lista quién lo usa
    sort -u "$DEP" | awk -F'|' '{k=$1"|"$2; u[k]=(k in u? u[k]", ":"") $3} END{for(k in u) print k"|"u[k]}' | sort | while IFS='|' read -r h p usos; do
      if [ "$h" = "SRV" ]; then reg AVISO internas "mongodb+srv $p" "no se prueba (registro SRV) — usado por $usos"; continue; fi
      # variables que usa el NAVEGADOR del usuario o que solo arman enlaces: que thor no llegue no es una falla
      solo_nav=1
      while IFS= read -r k; do [[ "$k" =~ (REDIRECT|FRONTEND|PUBLIC_FRONT|^DATABASE_URL$) ]] || solo_nav=0; done < <(echo "$usos" | tr ',' '\n' | sed -E 's/^ *//; s/^[^:]*://')
      ip=$(resolver "$h")
      if [ -z "$ip" ]; then
        if [ "$solo_nav" = 1 ]; then reg AVISO internas "$h:$p" "thor no resuelve el nombre, pero esa variable no abre conexiones (navegador, enlaces o marcador) — $usos"
        else reg FALLA internas "$h:$p" "no resuelve (DNS) — usado por $usos"; fi
        continue
      fi
      r=$(tcp "$ip" "$p")
      case "$r" in
        OK) if [ "$solo_nav" = 1 ] && [[ "$h" == localhost || "$h" == 127.* ]]; then reg AVISO internas "$h:$p" "enlace que apunta a localhost (los enlaces armados con él saldrían así) — $usos"; else reg OK internas "$h:$p" "conecta ($ip) — $usos"; fi;;
        *) if [ "$solo_nav" = 1 ]; then
             if [[ "$h" == localhost || "$h" == 127.* ]]; then reg AVISO internas "$h:$p" "enlace/origen que apunta a localhost y nada escucha ahí; si es una lista de orígenes permitidos, ignorar; si arma enlaces de correo, revisar — $usos"
             else reg AVISO internas "$h:$p" "thor no llega, pero esa variable no abre conexiones (navegador, enlaces o marcador; p. ej. DATABASE_URL solo la lee el código para reconocer la instalación) — $usos"; fi
           elif [ "$r" = TIMEOUT ]; then reg FALLA internas "$h:$p" "sin respuesta en ${TMO}s: firewall probable ($ip) — $usos"
           else reg FALLA internas "$h:$p" "rechaza la conexión: servicio caído o puerto cerrado ($ip) — $usos"; fi;;
      esac
    done
  fi
fi

# =====================================================================
# host|puerto|ruta|fuente|quién la usa
FUENTES="$(cat <<'LISTA'
procesos.ramajudicial.gov.co|443|/|Rama judicial: 23 ciudades (jepms)|bot judicial
consultaprocesos.ramajudicial.gov.co|443|/|Procesos Unificados (web)|bot principal
consultaprocesos.ramajudicial.gov.co|448|/api/v2/Procesos/Consulta/NombreRazonSocial|Procesos Unificados (API :448)|bot principal
procesojudicial.ramajudicial.gov.co|443|/|Proceso judicial|bot principal, API
vigenciaspublicas.ramajudicial.gov.co|443|/|Vigencias públicas Rama Judicial|bot principal
sirna.ramajudicial.gov.co|443|/|SIRNA|bot principal, API
antecedentes.policia.gov.co|7005|/WebJudicial/index.xhtml|Policía: antecedentes (:7005)|bot secundario
inhabilidades.policia.gov.co|8080|/|Policía: delitos sexuales (:8080)|bot secundario
srvcnpc.policia.gov.co|443|/|Policía: RNMC|bot principal
defunciones.registraduria.gov.co|8443|/VigenciaCedula/consulta|Registraduría: vigencia de cédula (:8443)|bots
estadisticaselectorales.registraduria.gov.co|443|/|Registraduría: estadísticas electorales|bots
apps.procuraduria.gov.co|443|/|Procuraduría: antecedentes|bots
www.procuraduria.gov.co|443|/|Procuraduría (portal)|bots
cfiscal.contraloria.gov.co|443|/|Contraloría: antecedentes fiscales|bots
www.funcionpublica.gov.co|443|/|SIGEP II|bots, API
sgr.jcc.gov.co|8181|/apex/f?p=138:1:0|Junta Central de Contadores (:8181)|bot secundario
www.superfinanciera.gov.co|443|/|Superfinanciera: sanciones|bot secundario
siis.ia.supersociedades.gov.co|443|/|Supersociedades SIIS|bot secundario
sucursal-digital-ext.supersociedades.gov.co|443|/|Supersociedades: procesos|bots
certificados.supernotariado.gov.co|443|/|Supernotariado|bot secundario
definicion.libretamilitar.mil.co|443|/|Libreta militar|bot principal
web.mintransporte.gov.co|443|/|SISCONMP (MinTransporte)|bot principal
www.garantiasmobiliarias.com.co|443|/|Garantías mobiliarias|bot principal
portal.paco.gov.co|443|/|PACO (portal)|bots
paco-api-v2-prod.azure-api.net|443|/|PACO (API)|bots
www.datos.gov.co|443|/|Datos abiertos (datos.gov.co)|bot principal
www.dian.gov.co|443|/|DIAN|API
muisca.dian.gov.co|443|/|DIAN MUISCA|API
www.rues.org.co|443|/|RUES|rues-search-by-queue, API
elasticprd.rues.org.co|443|/|RUES (elastic)|rues-search-by-queue
ruesapi.rues.org.co|443|/|RUES (API)|rues-search-by-queue
sanctionssearch.ofac.treas.gov|443|/|OFAC|bot principal
scsanctions.un.org|443|/|ONU: lista consolidada|bot principal
www.interpol.int|443|/|Interpol|bot principal
ws-public.interpol.int|443|/|Interpol (API)|bot principal
eumostwanted.eu|443|/|Europol|bot principal
www.worldbank.org|443|/|World Bank|bot principal
www.international.gc.ca|443|/|Sanciones de Canadá|bot principal
www.dea.gov|443|/|DEA|bot principal
www.cidob.org|443|/|CIDOB|bot principal
offshoreleaks.icij.org|443|/|Offshore Leaks|bots
dilisense.com|443|/|Dilisense|bot principal
duckduckgo.com|443|/|DuckDuckGo|bots
www.infobae.com|443|/|Infobae|bots
api.queryly.com|443|/|Infobae (buscador queryly)|bots
www.courtlistener.com|443|/|CourtListener (EE. UU.)|bot secundario
find-and-update.company-information.service.gov.uk|443|/|Companies House (Reino Unido)|bot secundario
www.gov.uk|443|/|GOV.UK: Teaching Regulation Agency|bot secundario
assets.publishing.service.gov.uk|443|/|GOV.UK (archivos)|bot secundario
apps.oct.ca|443|/|Ontario College of Teachers|bot secundario
www.ctc.ca.gov|443|/|California CTC|bot secundario
educator.ctc.ca.gov|443|/|California CTC (buscador)|bot secundario
opencorporates.com|443|/|OpenCorporates|API
api.groq.com|443|/|Groq (IA)|bots, API, app-jobs
api.openai.com|443|/|OpenAI (IA)|API
graph.microsoft.com|443|/|Microsoft Graph (Outlook/SharePoint)|API, app-jobs, notificaciones
login.microsoftonline.com|443|/|Microsoft login (tokens)|API, app-jobs
www.googleapis.com|443|/|Google APIs (Drive/Gmail)|API
gmail.googleapis.com|443|/|Gmail API|API, app-jobs
oauth2.googleapis.com|443|/|Google OAuth|API, app-jobs
nyc3.digitaloceanspaces.com|443|/|DigitalOcean Spaces (PDF y archivos)|API, reportes, app-jobs
github.com|443|/|GitHub (git pull)|despliegue
registry.npmjs.org|443|/|npm (npm install)|despliegue
LISTA
)"

if quiere fuentes; then
  titulo "6. SALIDA A LAS FUENTES DE LOS BOTS Y SERVICIOS EXTERNOS"
  echo "  (DNS + conexión TCP al puerto + respuesta HTTPS; $PAR a la vez)"
  tls_diag() {  # host ip puerto -> texto corto sobre quien presenta el certificado o donde se corta
    local h="$1" ip="$2" p="$3" o o2 em er
    tiene openssl || { echo ""; return; }
    o=$(echo | timeout 8 openssl s_client -connect "$ip:$p" -servername "$h" 2>&1)
    if echo "$o" | grep -q "BEGIN CERTIFICATE"; then
      em=$(echo "$o" | sed -n '/BEGIN CERTIFICATE/,/END CERTIFICATE/p' | openssl x509 -noout -issuer 2>/dev/null | sed -E 's/^issuer= *//' | cut -c1-80)
      echo " | certificado emitido por: ${em:-?}"
    else
      er=$(echo "$o" | grep -iE "alert|errno|reset|unexpected eof|error" | head -1 | cut -c1-60)
      o2=$(echo | timeout 8 openssl s_client -connect "$ip:$p" -servername example.com 2>&1)
      if echo "$o2" | grep -q "BEGIN CERTIFICATE"; then
        echo " | con su nombre se corta (${er:-sin detalle}) pero con otro nombre SÍ pasa: filtro por nombre (SNI) del firewall"
      else
        echo " | se corta con cualquier nombre (${er:-sin detalle})"
      fi
    fi
  }
  prueba_fuente() {  # idx host puerto ruta fuente quien
    local i="$1" h="$2" p="$3" ruta="$4" f="$5" q="$6" ip r out code t rc est det url
    local dest="$h:$p"
    ip=$(resolver "$h")
    if [ -z "$ip" ]; then
      printf 'FALLA|fuentes|%s|no resuelve el nombre (DNS) — %s [%s]\n' "$dest" "$f" "$q" > "$TMP/f.$i"; return
    fi
    r=$(tcp "$ip" "$p")
    if [ "$r" = TIMEOUT ]; then
      printf 'FALLA|fuentes|%s|sin respuesta TCP en %ss: BLOQUEO de firewall probable (pedir salida a %s puerto %s) — %s [%s]\n' "$dest" "$TMO" "$ip" "$p" "$f" "$q" > "$TMP/f.$i"; return
    elif [ "$r" = RECHAZADO ]; then
      printf 'FALLA|fuentes|%s|conexión rechazada (%s) — %s [%s]\n' "$dest" "$ip" "$f" "$q" > "$TMP/f.$i"; return
    fi
    if [ "$p" = 443 ]; then url="https://$h$ruta"; else url="https://$h:$p$ruta"; fi
    out=$(curl -sS -o /dev/null -A "$UA" --connect-timeout "$TMO" --max-time "$HTTP_TMO" -w '%{http_code} %{time_total}' "$url" 2>/dev/null); rc=$?
    if [ "$rc" -ne 0 ] && [[ "$rc" =~ ^(51|58|60)$ ]]; then
      out=$(curl -sS -k -o /dev/null -A "$UA" --connect-timeout "$TMO" --max-time "$HTTP_TMO" -w '%{http_code} %{time_total}' "$url" 2>/dev/null); rc2=$?
      code=${out%% *}; t=${out##* }
      if [ "$rc2" = 0 ]; then printf 'AVISO|fuentes|%s|HTTP %s en %ss, pero el certificado no es válido aquí (varios bots desactivan esa verificación)%s — %s [%s]\n' "$dest" "$code" "$t" "$(tls_diag "$h" "$ip" "$p")" "$f" "$q" > "$TMP/f.$i"; return; fi
      rc=$rc2
    fi
    code=${out%% *}; t=${out##* }
    if [ "$rc" -ne 0 ] || [ "$code" = "000" ]; then
      printf 'AVISO|fuentes|%s|TCP abre pero HTTPS falla: %s%s — %s [%s]\n' "$dest" "$(explica_curl "$rc")" "$( [[ "$rc" =~ ^(35|56|51|58|60)$ ]] && tls_diag "$h" "$ip" "$p")" "$f" "$q" > "$TMP/f.$i"; return
    fi
    case "$code" in
      403) est=AVISO; det="la red llega, pero el sitio responde 403 en ${t}s (normal en algunas API; si el bot falla aquí, puede ser bloqueo anti-bot o de IP)";;
      429) est=AVISO; det="HTTP 429: demasiadas consultas (límite del sitio)";;
      2*|3*|4*) est=OK; det="responde HTTP $code en ${t}s";;
      5*) est=AVISO; det="HTTP $code en ${t}s: el sitio responde con error (problema del lado de ellos)";;
      *) est=AVISO; det="HTTP $code en ${t}s";;
    esac
    printf '%s|fuentes|%s|%s — %s [%s]\n' "$est" "$dest" "$det" "$f" "$q" > "$TMP/f.$i"
  }
  # OJO: nunca usar "wait" sin argumentos aquí: con la copia a reportes/ (tee) se queda esperando para siempre.
  # Se espera solo a los PID de las pruebas, y se cuenta cuántas siguen vivas con kill -0.
  PIDS=()
  vivos() { local n=0 p; for p in "${PIDS[@]:-}"; do [ -n "$p" ] && kill -0 "$p" 2>/dev/null && n=$((n+1)); done; echo "$n"; }
  total=$(printf '%s\n' "$FUENTES" | grep -c '|')
  i=0
  while IFS='|' read -r h p ruta f q; do
    [ -z "$h" ] && continue
    i=$((i+1))
    prueba_fuente "$i" "$h" "$p" "$ruta" "$f" "$q" </dev/null &
    PIDS+=("$!")
    while [ "$(vivos)" -ge "$PAR" ]; do sleep 0.2; done
  done <<< "$FUENTES"
  # progreso cada 5 s mientras terminan las últimas pruebas
  seg=0
  while [ "$(vivos)" -gt 0 ]; do
    sleep 1; seg=$((seg+1))
    if [ $((seg % 5)) -eq 0 ]; then
      hechas=$(ls "$TMP"/f.* 2>/dev/null | wc -l)
      echo "  … $hechas de $total probadas (${seg}s)"
    fi
    [ "$seg" -ge 300 ] && { echo "  (pasaron 300 s: se corta la espera)"; break; }
  done
  for n in $(seq 1 "$i"); do
    [ -f "$TMP/f.$n" ] || continue
    IFS='|' read -r est sec dest det < "$TMP/f.$n"
    reg "$est" "$sec" "$dest" "$det"
  done
fi

# =====================================================================
titulo "7. RESUMEN"
nok=$(grep -c '^OK|' "$RES"); nav=$(grep -c '^AVISO|' "$RES"); nfa=$(grep -c '^FALLA|' "$RES")
echo "  OK: $nok   AVISO: $nav   FALLA: $nfa"
if [ "$nfa" -gt 0 ]; then
  echo; echo "  FALLAS:"
  grep '^FALLA|' "$RES" | awk -F'|' '{printf "   - [%s] %s: %s\n", $2, $3, $4}'
fi
if [ "$nav" -gt 0 ]; then
  echo; echo "  AVISOS:"
  grep '^AVISO|' "$RES" | awk -F'|' '{printf "   - [%s] %s: %s\n", $2, $3, $4}'
fi
bloq=$(grep '^FALLA|fuentes|' "$RES" | grep -i 'firewall' | awk -F'|' '{print $3}' | sort -u | tr '\n' ' ')
tls_cortes=$(grep '^AVISO|fuentes|' "$RES" | grep -c 'HTTPS falla')
bloq_int=$(grep '^FALLA|internas|' "$RES" | grep -i 'firewall' | awk -F'|' '{print $3}' | sort -u | tr '\n' ' ')
if [ -n "$bloq$bloq_int" ]; then
  echo; echo "  PARA EL TI DE LA UNIVERSIDAD (salida desde thor que parece bloqueada):"
  [ -n "$bloq" ] && echo "   Fuentes de los bots: $bloq"
  [ -n "$bloq_int" ] && echo "   Servicios internos/LexChains: $bloq_int"
fi
if [ "$tls_cortes" -ge 3 ]; then
  echo; echo "  POSIBLE FILTRO DE CONTENIDO EN LA RED: $tls_cortes sitios abren TCP pero cortan el saludo TLS (mira la línea de cada uno:"
  echo "  si dice 'filtro por nombre (SNI)' o el certificado lo emite el firewall, es la red de la universidad y no los sitios):"
  grep '^AVISO|fuentes|' "$RES" | grep 'HTTPS falla' | awk -F'|' '{print "   - " $3}'
fi
[ "$GUARDAR" = 1 ] && echo && echo "  Copia guardada en: $LOG"
if [ "$nfa" -gt 0 ]; then echo "  ATENCION: hay $nfa falla(s)."; exit 1; else echo "  Sin fallas."; exit 0; fi
