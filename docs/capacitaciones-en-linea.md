# Capacitaciones en línea

Plataforma de cursos para el personal de las empresas cliente. Corre en el mismo proceso y la misma base de datos (`sige_platform`) que ISGE 360, pero se abre únicamente en **https://capacitaciones.isge360.com**. La ruta `/cursos` del sitio principal no existe (responde 404).

## Quién entra y a qué pantalla

| Persona                                                      | Cómo entra                                                                                                                   | Pantalla                                                                                             |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Administrador general (`account_roles` con `platform_admin`) | Botón **Capacitaciones On line** en `/admin-dashboard`, o correo y clave de ISGE 360 en el subdominio                        | `/` (portal en vista previa), `/modulo/:id` (visor), `/empresa` (eligiendo la empresa) y `/catalogo` |
| Gerente de empresa (`company_manager`)                       | Botón **Capacitaciones On line** dentro de **Capacitaciones** de ISGE 360, o correo y clave de ISGE 360                      | `/` (portal en vista previa), `/modulo/:id` y `/empresa`                                             |
| Jefe de Proceso autorizado para cursos                       | El Gerente activa **Capacitaciones en Línea** en **Accesos del equipo** y el Jefe entra desde **Capacitaciones** de ISGE 360 | `/empresa` solo para su propia empresa                                                               |
| Trabajador                                                   | Cédula y clave propias, creadas en **Crear cuenta** con el código de su empresa                                              | `/` (portal), `/modulo/:id` y `/certificado/...`                                                     |

Las pantallas equivalen a los HTML originales: `portal.html` → `/`, `visor.html` → `/modulo/:id`, `empresa.html` → `/empresa`, `super.html` → `/catalogo`.

### Navegación y salida

No hay redirecciones por rol: cada persona llega a la ruta que abrió. Todas las pantallas muestran la barra `CourseNav` (`client/src/pages/online-courses/PortalPage.tsx`) con las secciones que su rol puede abrir (**Capacitaciones**, **Empresa**, **Catálogo**), un enlace **ISGE 360** para el personal administrativo y el botón **Salir**. Si alguien abre una pantalla que no le corresponde, ve un aviso y la barra para moverse.

**Salir** cierra las dos sesiones: la de cursos (`onlineCourses.logout`, cookie `course_sid`) y la compartida de ISGE 360 (`POST /api/auth/session/logout`, cookie `app_session_id`). Sin la segunda, la sesión compartida volvería a autenticar al usuario. Después muestra el formulario de ingreso.

### Vista previa del personal administrativo

El administrador general y el gerente recorren la aplicación igual que un trabajador: portal, búsqueda, módulos, lecciones y evaluaciones. Todos los módulos aparecen abiertos, sin secuencia ni fechas. Al calificar ven el resultado y las respuestas correctas, pero nada se guarda y no se emiten certificados (`staffTree`, `staffModule` y `previewEvaluation` en el servicio). El administrador general ve el catálogo general; el gerente ve además los campos privados de su empresa.

### Panel de empresa para el administrador general

En `/empresa` el administrador general elige la empresa en un selector (o llega desde el nombre de la empresa en `/catalogo`, que abre `/empresa?empresa=<id>`). Los procedimientos del panel aceptan un `companyId` opcional; el router lo resuelve con `actAsCompany`, que solo actúa para `platform_admin` y se ignora para cualquier otro rol.

El catálogo permite crear módulos dentro de los campos existentes y cargar capacitaciones; no crea campos nuevos.

Si alguien abre cualquier pantalla sin sesión, ve el formulario de ingreso.

## Sesión compartida entre isge360.com y el subdominio

- La cookie de ISGE 360 (`app_session_id`) se escribe con `Domain=isge360.com`, así el navegador la envía también a `capacitaciones.isge360.com`. Lo resuelve `sharedCookieDomain` en `server/_core/cookies.ts`. En `localhost` o con IP no se pone dominio.
- Las cookies antiguas sin dominio se reemplazan solas: cada respuesta autenticada (`createContext`, `/api/auth/session/me`) vuelve a escribir la cookie con dominio y borra la copia antigua (`applySessionCookie`).
- El botón **Capacitaciones On line** del área de Capacitaciones apunta a `/api/auth/session/continue?to=/empresa&companyId=...`. Esa ruta verifica que la persona puede administrar cursos de esa misma empresa, guarda únicamente esa selección temporal en la sesión compartida y redirige al subdominio. Solo acepta `/`, `/catalogo` y `/empresa` como destino.
- En el subdominio, `readCourseActor` (`server/onlineCourses/service.ts`) busca primero la sesión propia de cursos (`course_sid`, 12 horas) y, si no hay, la sesión de ISGE 360. Con esta última reconoce al administrador general y al gerente; los trabajadores siempre usan `course_sid`.
- La autorización de un Jefe para cursos se guarda por `(empresa, cuenta)` en `companyOnlineCourseAccess`. Es independiente de **Coordinador de empresa**: no concede edición de módulos de ISGE 360, acceso a otros procesos, nómina, equipo ni otras empresas. El servidor la comprueba en cada solicitud; revocar el permiso o suspender al Jefe bloquea el panel inmediatamente, incluso si tenía una sesión de cursos abierta.
- Si la misma cuenta administra cursos en más de una empresa, no se escoge ninguna automáticamente. Cada entrada desde ISGE 360 debe indicar la empresa activa; el servidor la valida otra vez en cada petición del panel.
- Si existe una sesión ISGE 360 válida, esa identidad tiene prioridad sobre una cookie `course_sid` previa del mismo navegador. Así un Jefe estándar no puede heredar la sesión administrativa de cursos de otra persona.
- **Salir** cierra también la sesión de ISGE 360, porque es la misma cookie (ver «Navegación y salida»).

Variable opcional: `COOKIE_DOMAIN`, para cuando el dominio registrable tiene más de dos partes (por ejemplo `empresa.com.ec`).

## Código de inscripción de la empresa

El trabajador escribe este código en **Crear cuenta**; así queda asociado a su empresa. Se guarda en `courseCompanySettings.regCode` (único por empresa). Una empresa queda habilitada en capacitaciones en cuanto tiene código.

| Quién                 | Dónde lo edita                                                        | Reglas                                                                                                |
| --------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Gerente de empresa    | **Datos Generales** dentro de `/manager-dashboard`                    | Solo su empresa. Entre 4 y 32 caracteres.                                                             |
| Administrador general | `/admin-dashboard`, tabla **Códigos de inscripción a capacitaciones** | Cualquier empresa. Si guarda el campo vacío, se genera un código a partir del nombre (`EMPRES-1A2B`). |

Dos empresas no pueden compartir código; el servidor responde «Ese código ya lo usa otra empresa.»

El catálogo (`/catalogo`) ya no edita códigos: solo lista empresas y número de trabajadores. El panel `/empresa` del subdominio conserva su botón **Cambiar código** para el gerente.

### API (tRPC `courseRegCodes`, `server/routers/courseRegCodes.ts`)

| Procedimiento | Guardia                                | Uso                                        |
| ------------- | -------------------------------------- | ------------------------------------------ |
| `mine`        | `companyProcedure` + sesión de gerente | Código de la empresa del gerente           |
| `setMine`     | `companyProcedure` + sesión de gerente | Cambiar ese código                         |
| `list`        | `adminProcedure`                       | Todas las empresas con su código           |
| `set`         | `adminProcedure`                       | Cambiar o generar el código de una empresa |

Un jefe de proceso o un usuario normal de plataforma recibe error en `mine` y `setMine`. La lógica compartida vive en `listCompanyRegCodes`, `getCompanyRegCode` y `saveCompanyRegCode` del servicio de cursos.

## Retiro seguro de contenido

Los paneles **Catálogo** y **Empresa** muestran un basurero junto a cada campo, módulo y capacitación que el administrador puede gestionar. La acción siempre solicita confirmación y el servidor comprueba la propiedad: el administrador general opera únicamente el catálogo general, y el gerente o Jefe autorizado opera únicamente los campos propios de su empresa.

- Si el elemento y sus descendientes no tienen resultados, visitas ni certificados, se eliminan como borrador sin uso.
- Si ya existe cualquier avance, visita o certificado, el elemento se **archiva**. Deja de aparecer en el portal, la búsqueda, los módulos y los paneles activos, pero no se borra ningún resultado ni certificado emitido.
- Un campo o módulo archivado archiva también el contenido activo que contiene. Una capacitación archivada no retira su módulo ni las demás capacitaciones.
- Los certificados ya emitidos siguen consultando sus datos históricos. No existe borrado físico de contenido con historial.

La migración `0097_course_content_archiving.sql` es aditiva: agrega `archivedAt` a `courseFields`, `courseModules` y `courseLessons`; no modifica registros existentes.

## Retiro y reincorporación de trabajadores

En **Seguimiento del personal**, el basurero de cada persona permite **Retirar de capacitaciones**. La confirmación identifica el nombre y la cédula exactos. El servidor verifica nuevamente esa identidad y la pertenencia del registro a la empresa; nunca retira personas en bloque por su nombre ni fusiona inscripciones repetidas automáticamente.

- **Personal activo** es la vista inicial. Solo estas inscripciones cuentan en el panel y el catálogo, se exportan a Excel y participan en **Análisis de Avance**.
- **Personal retirado** conserva la consulta del avance y las calificaciones. Desde ahí se puede **Reincorporar** el mismo registro, sin crear una persona nueva ni perder su historial.
- El retiro marca `courseWorkers.retiredAt` y `retiredByAccountId`, y revoca únicamente las sesiones de trabajador de esa inscripción en esa empresa. Las nuevas solicitudes y el ingreso con su cédula se rechazan mientras esté retirado. Una petición que ya estaba ejecutándose no se cancela retroactivamente.
- La cédula permanece reservada dentro de la empresa: volver a registrarse con el mismo identificador no reincorpora automáticamente. Cambiar o restablecer la clave tampoco reincorpora. La reincorporación no abre sesiones; el trabajador debe ingresar de nuevo.
- Se conservan los resultados, intentos, visitas, excepciones de acceso y códigos de certificados con sus IDs originales. El trabajador recupera el acceso a sus certificados al reincorporarse.
- Estas inscripciones son independientes de **Nómina**, `accounts`, roles y sesiones administrativas de ISGE 360. Retirar una inscripción no suspende a un gerente o Jefe de Proceso ni afecta otra inscripción con la misma cédula en otra empresa.

Los procedimientos `onlineCourses.retireWorker` y `onlineCourses.reinstateWorker` usan la autorización del panel de empresa ya existente. El administrador general debe elegir una empresa; el gerente y el Jefe autorizado quedan limitados a la suya. Las operaciones y la apertura de sesiones de trabajador bloquean la misma fila dentro de una transacción para impedir que un ingreso simultáneo deje una sesión utilizable tras el retiro.

La migración `0101_course_worker_retirement.sql` es aditiva: añade dos columnas opcionales; los registros existentes quedan activos (`NULL`). No contiene borrados, cambios de identificador ni modificaciones a datos de otros módulos.

## Lectura por páginas y recuperación de posición

El visor de `/modulo/:id` muestra una página de lectura a la vez: **objetivo e introducción**, cada elemento de **bloques**, **cierre**, **ejemplo**, **lecturas** y **nota**. Las secciones opcionales vacías no generan páginas. El formato JSON no cambia y las capacitaciones ya cargadas usan directamente sus mismos campos `t` y `html`, sin volver a subirlas.

Al pie aparecen **Anterior** y **Siguiente**; en la última página de lectura aparece **Ir a la evaluación**. El indicador **Página X de Y** y su barra permanecen visibles durante la lectura. La evaluación es una pantalla separada y no cuenta como una página de contenido. Recorrer el material no equivale a aprobar: se conserva el requisito de 80% y los certificados existentes.

La posición de cada trabajador se guarda en el servidor al navegar, por capacitación y versión del contenido. La interfaz espera la confirmación antes de cambiar de página y muestra el error sin sacar al trabajador si falla el guardado. Se puede regresar a páginas ya recorridas; el servidor rechaza saltos a páginas aún no alcanzadas y evaluaciones antes del final. Si cambia el contenido o las preguntas, se reinicia la posición de lectura de esa versión, sin borrar resultados ni certificados anteriores. La selección de capacitación y la preferencia de numeración usan además almacenamiento local separado por identidad; el servidor conserva la última capacitación recorrida para recuperar la selección en otro navegador.

La vista previa administrativa conserva la posición únicamente en ese navegador: no escribe avances del personal, resultados ni certificados. El trabajador puede activar o desactivar **Numerar títulos de bloques**, sin modificar los títulos originales del JSON.

El HTML de lectura se reconstruye mediante una lista permitida de elementos y estilos. Admite tarjetas con estilos inline acotados, listas `ul`/`ol`/`li`, enlaces seguros y respuestas desplegables `details`/`summary`. No ejecuta scripts, atributos de eventos, formularios ni contenido incrustado; las clases CSS y reglas globales arbitrarias del archivo no se incorporan. Los enlaces se abren en una pestaña nueva sin acceso a la pestaña del curso.

La tabla nueva `courseLessonReadingProgress` es independiente y compartida entre años. El bootstrap `scripts/course-reading-additive-schema.mjs`, incluido y verificado en la imagen final de Docker, crea únicamente esa tabla vacía y valida su estructura; no modifica las tablas ni los registros existentes. La lectura cuenta como historial a efectos del retiro seguro de contenido.

## Pruebas

- `server/__tests__/sessionCookie.test.ts`: dominio de la cookie y limpieza de la copia antigua.
- `server/__tests__/onlineCourses.test.ts`: destinos permitidos del enlace de continuación y URL de salida.
- `server/__tests__/onlineCourses.integration.test.ts` (MySQL): ingreso al catálogo con la sesión de ISGE 360, vista de administrador sin guardar avance, edición del código por gerente y administrador, rechazo a jefe de proceso, flujo completo de cursos y certificados, y retiro seguro: archivado cuando existe historial, eliminación de borradores y aislamiento por propietario.
- `server/__tests__/onlineCourseManagementAccess.integration.test.ts` (MySQL): autorización y revocación del Jefe, aislamiento por empresa, suspensión y selección explícita cuando una cuenta tiene dos empresas autorizadas.
- `client/src/pages/online-courses/CourseViewerPage.test.tsx`: páginas, guardado confirmado, recuperación, aislamiento de identidades y vista previa.
- `client/src/pages/online-courses/CourseLessonHtml.test.tsx`: listas, enlaces y desplegables; exclusión de HTML y estilos peligrosos.
- `server/__tests__/courseReadingSchema.test.ts`: compatibilidad del modelo con JSON anterior, posiciones y bootstrap aditivo empaquetado.
