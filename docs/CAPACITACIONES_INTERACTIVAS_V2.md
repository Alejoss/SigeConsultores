# Capacitaciones interactivas: guía de autoría JSON v2

El autor entrega **un archivo JSON declarativo**. La plataforma dibuja las pantallas, administra la interacción, guarda el avance y califica la evaluación. No se entrega un programa, HTML, CSS, JavaScript ni un paquete SCORM.

Esta guía acompaña la mejora aprobada del formato v2. Los ejemplos son material para validación y QA; no acreditan que la mejora esté desplegada ni que las pruebas funcionales hayan terminado.

## Archivos de referencia

| Archivo | Uso |
| --- | --- |
| [pnsst-interactiva-v2.json](examples/pnsst-interactiva-v2.json) | Referencia completa: 18 pantallas, cinco etapas, los nueve tipos de componente y cinco preguntas finales. |
| [ejemplo-minimo-interactivo-v2.json](examples/ejemplo-minimo-interactivo-v2.json) | Las dos pantallas originales del Anexo A del Word, con evaluación corregida a cinco preguntas y aprobación con cuatro aciertos. |
| [bodega.svg](../client/public/course-assets/bodega.svg) | Dibujo original limpio de la bodega, referenciado como `asset:bodega.svg`. |

El contenido de la referencia PNSST procede del HTML y del Word aportados por el usuario. **Antes del uso real, el responsable competente debe validar las cifras, las fuentes y el texto legal.** La conversión conserva ese material; no constituye una investigación normativa ni agrega fuentes oficiales verificadas. No se incluyeron lecturas porque el HTML no aporta URL de profundización comprobadas.

## Preparar el contenido antes de pedirlo a una IA

Defina una acción observable como objetivo: «Al terminar, podrás reconocer peligros y decidir cómo reportarlos». Use una idea central para todo el curso y una idea por pantalla. Prefiera situaciones del puesto de trabajo y explique cada término técnico al usarlo por primera vez.

Procure 25 a 35 palabras de apoyo por pantalla. Los detalles de las tarjetas y las explicaciones se revelan durante la práctica. Al menos la mitad de las pantallas debe tener una interacción. Evite más de dos pantallas consecutivas de lectura. Escriba pocas cifras y solo si cambian una decisión; conserve su fuente en el material editorial aprobado.

La duración estimada habitual es de 12 a 18 minutos. Si supera 20 minutos, considere dividir el curso. `duracionMin` es un entero y expresa la estimación, no una duración ya cursada. La referencia completa usa 15; el ejemplo mínimo conserva los cinco minutos del Anexo A.

## Contrato del archivo

Los nombres y mayúsculas de los campos son exactos. Un JSON válido no lleva comentarios, comas finales ni bloques de código alrededor del contenido del archivo.

| Campo | Regla |
| --- | --- |
| `schemaVersion` | Obligatorio, texto fijo `"2.0"`. |
| `id` | Obligatorio, identificador del contenido sin espacios. Use letras, números, guiones o guiones bajos; no es la identidad del autor ni del trabajador. |
| `titulo` | Obligatorio, hasta 160 caracteres. No usar `title`, que pertenece al formato anterior. |
| `idioma` | Obligatorio, `"es"`. |
| `duracionMin` | Obligatorio, minutos estimados como número entero positivo. |
| `objetivo` | Obligatorio, frase observable con «podrás…». |
| `modulos` | Obligatorio, lista de etapas internas `{ "id": "m1", "nombre": "Peligros" }`. |
| `pantallas` | Obligatorio, lista ordenada de pantallas. |
| `evaluacion` | Obligatorio, objeto con `preguntas` y, opcionalmente, `aprueba`. Los ejemplos especifican `aprueba: 4`. |
| `certificado` | Opcional. En este contrato, usar únicamente `firmas`, con dos etiquetas de texto. Si se omite, se usan las etiquetas predeterminadas. |
| `lecturas` | Opcional, lista `{ "titulo", "descripcion", "url" }` de lecturas verificadas. No cuenta en la duración estimada. |
| `nota` | Opcional, aviso final breve. |

Cada pantalla lleva exactamente `id`, `modulo`, `titulo`, `completa` y `componentes`. Los `id` de pantalla son únicos dentro del curso. `modulo` debe coincidir con un `id` de `modulos`. El título tiene hasta 60 caracteres y no lleva numeración: el motor muestra el avance.

```json
{
  "id": "p01",
  "modulo": "m1",
  "titulo": "La idea central",
  "completa": "al_interactuar",
  "componentes": [
    {
      "tipo": "tarjetas_reveladas",
      "tarjetas": [
        {
          "icono": "",
          "titulo": "Prevenir",
          "detalle": "Actuar antes de que alguien se lastime.",
          "tono": "teal"
        }
      ]
    }
  ]
}
```

Este fragmento ilustra una pantalla, no un curso importable. Para importar, use un archivo completo con evaluación final de cuatro a diez preguntas.

Los textos admiten `**negrita**`, `*énfasis*` y dos saltos de línea para separar párrafos. No use etiquetas HTML ni sintaxis de enlaces, imágenes o tablas Markdown. No agregue estilos, clases, scripts, eventos o campos inventados. Los componentes no necesitan `id`: el servidor identifica su estado por el índice dentro de la pantalla y la versión del contenido.

### Etapas no equivale a Módulo del catálogo

`modulos` agrupa las etapas del recorrido de una sola capacitación. No crea campos ni módulos nuevos del catálogo. Primero se elige un **Módulo existente de la plataforma** y después se carga ahí el archivo. Las cinco etapas de la referencia son «Qué es», «Mis derechos», «Peligros», «Actúo» y «Mi parte».

El `id` del JSON identifica el contenido, pero no autoriza cambios sobre otra capacitación. Reutilizarlo no reemplaza automáticamente un curso existente. Cualquier edición o sustitución debe pasar por la operación autorizada de la plataforma y conservar el historial correspondiente.

## Catálogo de los nueve componentes

En cada objeto, `tipo` selecciona el componente. Se recomienda una sola actividad interactiva principal por pantalla.

| Tipo | Campos | Límites y finalización |
| --- | --- | --- |
| `texto` | `estilo`, `texto` | Estilo `lead`, `normal` o `suave`. Hasta 40 palabras como recomendación editorial; excederlas genera advertencia. No bloquea. |
| `destacado` | `estilo`, `texto` | Estilo `central`, `callout` o `alerta`. No bloquea. |
| `tarjetas_reveladas` | `tarjetas`, opcional `alCompletar` | De una a seis tarjetas. Cada tarjeta lleva `icono`, `titulo`, `detalle`, `tono`. Termina al ver todas; `alCompletar` es un `destacado` opcional. |
| `preguntas_inmediatas` | `modo`, opcional `secuencial`, `items` | `modo`: `botones` o `lista`; `secuencial` es booleano. De una a cinco preguntas, con dos a cuatro opciones cada una. Termina al resolver todas, no exige acertarlas. |
| `flujo` | `pasos` | De uno a cinco pasos, máximo cuatro palabras por paso. No bloquea. |
| `ordenar_secuencia` | `estilo`, `items`, opcionales `etiquetas`, `pistas`, `mensajeFinal` | `estilo: "escalera"`; de tres a seis ítems. El archivo los entrega en el orden correcto; el motor los mezcla. Termina al ubicar todos. |
| `grafico_barras` | `titulo`, `baseCero`, `datos` | De una a siete barras; `baseCero: true`. Tocar una barra muestra su detalle. No bloquea el avance. |
| `barras_meta` | `boton`, `grupos` | Cada grupo lleva `titulo` y `barras`; cada barra, `etiqueta`, `valor`, `max`, `color`. `max` debe ser positivo y `valor` estar entre cero y `max`. Termina al pulsar el botón. |
| `escena_interactiva` | `imagen`, `descripcionAccesible`, `puntos`, opcional `textoFinal` | SVG o PNG registrado en la plataforma. Cada punto lleva `id`, `nombre`, `explicacion`, `zona` y opcional `pista`. Termina al encontrar todos. |

Los seis tonos de tarjeta son `teal`, `ora`, `grn`, `blu`, `red` y `yel`. Los colores de `barras_meta` son `navy`, `verde`, `teal`, `ora`, `grn`, `blu`, `red` y `yel`. Son nombres del catálogo, no códigos CSS ni colores hexadecimales. El semáforo debe decir «Rojo», «Amarillo» o «Verde» en texto; el color no basta.

### Preguntas formativas y casos

Cada ítem de `preguntas_inmediatas` lleva `enunciado`, `opciones`, `correcta`, `explicacion` y, opcionalmente, `pista`. `correcta` es un índice entero que empieza en cero. Con cuatro opciones, los índices válidos son `0`, `1`, `2` y `3`.

Al acertar, se muestra la explicación y la pregunta termina. Al fallar, se muestra la pista y se puede reintentar. Tras dos errores, se revela la correcta con su explicación y se da la pregunta por terminada. Si solo hay dos opciones, basta un error para revelar la correcta. Estas actividades enseñan y **no suman nota**.

`secuencial: true` desbloquea la siguiente decisión cuando termina la anterior. Sirve para un caso corto; evite ramas largas y más de tres decisiones narrativas. En la referencia, el turno de Carlos contiene tres decisiones en lista.

`alCompletar` pertenece a `tarjetas_reveladas`. No lo añada a `preguntas_inmediatas`. Los textos de cierre y el flujo posteriores a las preguntas se expresan como componentes normales de la misma pantalla, conforme al catálogo del Word.

### Ordenar y mostrar cifras

Los ítems de `ordenar_secuencia` llevan `titulo` y `detalle`. `etiquetas` contiene `arriba` y `abajo`. Si usa `pistas`, entregue una por cada ítem del orden correcto. `mensajeFinal` refuerza la acción aprendida.

Cada dato de `grafico_barras` contiene `etiqueta`, `valor` numérico no negativo y `detalle`. No use porcentajes de ancho como si fueran datos. En `barras_meta`, la plataforma calcula el ancho como `valor / max`. La referencia conserva las cifras del HTML y emplea los valores reales, en lugar de sus porcentajes de animación redondeados.

## Cuándo se puede continuar

Use `completa: "siempre"` para lectura, flujo o gráfico de barras. La pantalla se marca completa al visitarla; tocar las barras es opcional. Use `completa: "al_interactuar"` cuando la actividad principal debe terminar antes de habilitar **Continuar**. Esta segunda opción exige un componente interactivo obligatorio.

Si una pantalla contiene varias actividades obligatorias, todas deben terminar. Volver atrás no borra lo ya completado. **Atrás** está permitido salvo en la primera pantalla. Al volver a una pantalla completa, **Continuar** sigue habilitado.

El progreso es pantallas completadas dividido entre el total de pantallas más una unidad por la evaluación. La referencia tiene 18 pantallas y una evaluación. Al aprobar, el indicador pasa a 100 %. Las etapas muestran el paso actual y distinguen los completos con marca y texto.

## Evaluación final y certificado

La evaluación final contiene **entre cuatro y diez preguntas**, con exactamente cuatro opciones cada una. Cada pregunta lleva solo `enunciado`, `opciones` y `correcta`. Distribuya las respuestas correctas en posiciones variadas. Una demo con una única pregunta no cumple el contrato, aunque aparezca así en el Anexo A original.

`aprueba` expresa el mínimo de aciertos, no una nota sobre diez ni un porcentaje. Si se omite, el mínimo es el 80 %, redondeado hacia arriba al siguiente entero. En ambos ejemplos hay cinco preguntas y `aprueba: 4`: tres aciertos reprueban y cuatro aprueban.

Se deben responder todas antes de **Revisar respuestas**. Si faltan, se informa cuántas. Al calificar, se muestra la respuesta correcta y el resultado por pregunta. Se puede repetir una evaluación no aprobada sin límite. El certificado se habilita únicamente después de una aprobación registrada por el servidor.

### Ajustes aprobados frente al HTML y al Word

La identidad del trabajador, su empresa y la fecha oficial provienen de los registros autorizados de la plataforma. El trabajador **no puede editar nombres, cédula, empresa ni fecha de emisión desde el certificado**. La corrección de datos debe realizarse por el procedimiento administrativo autorizado.

El logo es el de la empresa autorizado en la plataforma. No se ofrece un campo libre para que el trabajador suba un logo. El JSON no lleva imágenes de logos, datos de identidad ni fechas inventadas.

La duración de formación del certificado corresponde a `duracionMin`, expresada en minutos; no se usa la hora fija de los cursos anteriores ni el texto «15 a 18 minutos» del HTML. El inicio y el fin se registran para trazabilidad, pero su diferencia puede incluir pausas y no acredita tiempo activo de aprendizaje.

`certificado.firmas` contiene dos **etiquetas configurables**, por ejemplo `"Responsable de SST"` y `"Representante legal"`. Son líneas de firma, no firmas digitales ni nombres de personas cargados por el trabajador. La referencia completa conserva las dos etiquetas del HTML.

La salida debe ser una sola hoja A4 vertical, con módulos o etapas recorridos, aciertos, nota sobre diez, sello de aprobado, dos líneas de firma y código de referencia oficial. No debe imprimir botones ni menús. La identidad, fecha y referencia oficiales no se sustituyen por el identificador local generado por el HTML. Una consulta pública verificable solo debe anunciarse cuando exista y haya pasado QA.

## Recursos de escena y lecturas seguras

El curso cabe en **un único archivo JSON**, salvo el recurso gráfico de una escena. Ese recurso se ubica en el almacén de la plataforma; el JSON contiene solo una referencia como `"imagen": "asset:bodega.svg"`. No incruste SVG, base64, URL `data:`, enlaces de imagen remota ni rutas de disco dentro del JSON.

El autor o administrador debe registrar el SVG o PNG real mediante el procedimiento autorizado de recursos. El nombre debe quedar en el registro o allowlist que resuelve el backend. Una referencia sintácticamente válida no prueba que el archivo exista. No invente nombres de recursos ni solicite que la IA inserte el dibujo directamente en el JSON.

Use recursos de **hasta 150 KB**. Los SVG se limpian: sin scripts, `style`, eventos, enlaces externos, `foreignObject` ni contenido incrustado. El dibujo de referencia está en `client/public/course-assets/bodega.svg`, conserva `viewBox="0 0 400 240"` y `xmlns`. Se retiraron las áreas `hit`, las marcas `found` y los grupos y atributos interactivos `hz`; el motor añade las zonas de interacción desde los datos.

Cada `zona` es un rectángulo porcentual medido desde la esquina superior izquierda. `x` e `y` indican posición; `ancho` y `alto`, tamaño. Debe quedar dentro del 100 % de la imagen. Para convertir coordenadas originales, use `x / anchoImagen × 100`, `y / altoImagen × 100` y la misma regla para el tamaño.

| Punto en la bodega | x % | y % | ancho % | alto % |
| --- | ---: | ---: | ---: | ---: |
| Charco de aceite | 21.5 | 78.333333 | 27 | 16.666667 |
| Cable pelado con chispa | 42.5 | 40 | 15.5 | 29.166667 |
| Cajas inestables en lo alto | 4 | 2.5 | 25 | 28.333333 |
| Salida de emergencia bloqueada | 79 | 20 | 19 | 52.5 |
| Herramientas en el pasillo | 56.5 | 77.5 | 17.5 | 16.666667 |

Se conservaron las coordenadas de las áreas originales del HTML; para el charco se tomó el rectángulo envolvente de su elipse. Las pistas y explicaciones proceden del mismo HTML. El motor debe mostrar el contador, las marcas con texto y una lista accesible; cada zona debe funcionar con teclado.

Las lecturas opcionales usan HTTPS y solo estos dominios autorizados: `isge360.com`, `trabajo.gob.ec`, `salud.gob.ec`, `iess.gob.ec`, `ilo.org` e `insst.es`. Los subdominios deben pertenecer realmente al dominio permitido; no basta una coincidencia de texto. No use credenciales en la URL ni puertos distintos de HTTPS. Los enlaces se abren sin acceso a la pestaña de origen (`noopener`).

Que un dominio esté permitido no acredita que una página exista ni que sea una fuente pertinente. Abra y verifique la URL antes de incorporarla. Si no dispone de una lectura comprobada, omita `lecturas`.

## Cargar el JSON y corregir errores

El punto de entrada existente es **Cargar capacitación** dentro del Módulo seleccionado. El administrador general opera en `/catalogo`; el gerente o responsable autorizado, en `/empresa`, dentro de su alcance. El visor está en `/modulo/:id`. Son rutas del subdominio de capacitaciones; no use `/cursos` del sitio principal.

La mejora v2 debe **extender este importador**, no crear una carga paralela ni convertir los cursos existentes. El selector acepta `.json`; el servidor decide por `schemaVersion`. Un archivo sin `schemaVersion` sigue el motor v1 actual. `"2.0"` selecciona v2. No elimine el HTML de los archivos v1 ni vuelva a subirlos por este cambio.

Para una carga de prueba autorizada:

1. Seleccione el Campo y el Módulo existentes que correspondan al curso.
2. Compruebe que cualquier escena use un recurso real registrado.
3. Pulse **Cargar capacitación** y seleccione el archivo JSON completo.
4. Revise errores y advertencias. La interfaz debe mostrar la ruta exacta del campo; el servidor debe volver a validar antes de guardar.
5. Corrija el archivo, vuelva a cargarlo y recórralo en vista previa. La vista previa administrativa no debe escribir avance del personal, intentos ni certificados reales.
6. Haga el QA funcional antes de habilitar el curso para uso real. No declare una carga o un despliegue exitosos solo porque la sintaxis JSON sea válida.

Esta preparación de artefactos no ejecuta esos pasos sobre una base de datos ni sobre producción.

| Diagnóstico | Acción del autor |
| --- | --- |
| `pantallas[3].componentes[1].items[2].correcta: debe ser un número entre 0 y 3` | Revisar el índice de la tercera pregunta de ese componente; los índices de la ruta también empiezan en cero. |
| `pantallas[0].modulo: debe referenciar un módulo existente` | Usar un `id` presente en `modulos`. |
| `pantallas[0].componentes[0].texto: no se permite HTML, CSS ni JavaScript` | Retirar etiquetas y código; usar únicamente texto y las dos marcas permitidas. |
| `evaluacion.preguntas: debe contener entre 4 y 10 elementos` | Crear una evaluación completa, no una pregunta de muestra. |
| `lecturas[0].url: solo HTTPS en dominios permitidos` | Verificar protocolo, dominio y página; si no hay URL comprobada, omitir la lectura. |
| Advertencia por más de 40 palabras en `texto` | Abreviar el apoyo o mover detalles a la práctica. |
| Advertencia por más de dos pantallas seguidas sin interacción | Intercalar una actividad que aporte aprendizaje. |
| Advertencia por más de 25 pantallas | Revisar la duración o dividir el curso. |
| Advertencia por correctas siempre en la misma posición | Variar la posición sin cambiar la respuesta correcta. |

Los errores de estructura, tipos, identificadores duplicados, opciones fuera de rango, código en textos o recursos no autorizados bloquean la carga o publicación. Las advertencias editoriales deben revisarse y mostrarse al autor; no equivalen a un fallo de sintaxis.

El validador compartido también aplica límites de protección: JSON de hasta 200.000 bytes, hasta 100 pantallas, 20 etapas y 12 componentes por pantalla. Estos topes no son objetivos editoriales: se recomienda no exceder 25 pantallas. Los límites del catálogo siguen siendo obligatorios aunque el archivo no alcance el tamaño máximo.

## Plantilla exacta para pedir el archivo a una IA

Copie el siguiente prompt y sustituya los campos entre corchetes. Proporcione después el material aprobado y, si corresponde, el registro de recursos. La respuesta solicitada es **un archivo JSON**, no una aplicación.

```text
Crea UN ARCHIVO JSON de capacitación interactiva, listo para validar con el contrato JSON v2. Devuelve únicamente el objeto JSON completo: sin explicación, sin bloque Markdown, sin programa, sin HTML, sin CSS, sin JavaScript y sin SCORM.

Tema: [TEMA].
Público y puesto de trabajo: [PÚBLICO Y PUESTO].
Acción observable al terminar: [ACCIÓN].
Duración estimada en minutos enteros: [DURACIÓN].
Identificador del contenido sin espacios: [ID DEL CURSO].
Etapas internas: [LISTA DE ETAPAS].
Número de pantallas previsto: [NÚMERO].
Número de preguntas finales, entre 4 y 10: [NÚMERO].
Mínimo de aciertos para aprobar: [MÍNIMO; si no se indica, omite aprueba y se aplicará 80 % redondeado hacia arriba].
Dos etiquetas de firma autorizadas: [ETIQUETA 1] y [ETIQUETA 2].
Recursos de escena ya registrados y sus dimensiones: [REGISTRO REAL; si no hay, NO uses escena_interactiva].
Lecturas HTTPS ya verificadas: [URL VERIFICADAS; si no hay, omite lecturas].
Material aprobado: [PEGAR MATERIAL].

Usa exactamente los campos raíz schemaVersion:"2.0", id, titulo (hasta 160 caracteres), idioma:"es", duracionMin, objetivo, modulos, pantallas y evaluacion. Opcionales: certificado, lecturas y nota. No agregues title, autor, usuario, empresa, fechas, logo ni campos inventados. objetivo debe expresar lo que la persona podrá hacer.

modulos es una lista de etapas {id,nombre} del curso; no son nuevos Módulos del catálogo. Cada pantalla tiene id único, modulo que existe en modulos, titulo de hasta 60 caracteres sin números de orden, completa y componentes. Los componentes no necesitan id. Usa siempre para lectura y al_interactuar cuando deba terminar una actividad. No uses al_interactuar sin actividad obligatoria.

Catálogo exacto:
- texto: {tipo:"texto",estilo:"lead"|"normal"|"suave",texto}; hasta 40 palabras de apoyo.
- destacado: {tipo:"destacado",estilo:"central"|"callout"|"alerta",texto}.
- tarjetas_reveladas: {tipo:"tarjetas_reveladas",tarjetas:[{icono,titulo,detalle,tono}],alCompletar?}; entre 1 y 6 tarjetas. alCompletar, si existe, es un destacado. Tonos: teal,ora,grn,blu,red,yel.
- preguntas_inmediatas: {tipo:"preguntas_inmediatas",modo:"botones"|"lista",secuencial:boolean,items:[{enunciado,opciones,correcta,explicacion,pista?}]}; entre 1 y 5 ítems, de 2 a 4 opciones. correcta es índice desde 0. Se termina tras acertar o tras 2 errores; con 2 opciones, tras 1 error. Son formativas y no suman nota. secuencial:true sirve para un caso de hasta 3 decisiones. No agregar alCompletar a este tipo.
- flujo: {tipo:"flujo",pasos:[texto]}; de 1 a 5 pasos de hasta 4 palabras.
- ordenar_secuencia: {tipo:"ordenar_secuencia",estilo:"escalera",etiquetas?:{arriba,abajo},items:[{titulo,detalle}],pistas?:[texto],mensajeFinal?}; de 3 a 6 ítems, SIEMPRE en orden correcto; el motor los mezcla. Si hay pistas, una por ítem.
- grafico_barras: {tipo:"grafico_barras",titulo,baseCero:true,datos:[{etiqueta,valor,detalle}]}; de 1 a 7 barras, valores no negativos. Interacción opcional, no bloquea.
- barras_meta: {tipo:"barras_meta",boton,grupos:[{titulo,barras:[{etiqueta,valor,max,color}]}]}; max positivo, 0 <= valor <= max. Colores: navy,verde,teal,ora,grn,blu,red,yel. Se completa al pulsar. Usar valores reales, no porcentajes de ancho redondeados.
- escena_interactiva: {tipo:"escena_interactiva",imagen:"asset:RECURSO.svg",descripcionAccesible,puntos:[{id,nombre,explicacion,zona:{x,y,ancho,alto},pista?}],textoFinal?}; solo si el recurso SVG o PNG existe en el registro autorizado. Zonas en porcentajes dentro de la imagen. Nunca incrustar SVG ni base64 ni URL remota. El recurso real se registra aparte por autor o administrador, hasta 150 KB y limpio de scripts, estilos, eventos y enlaces externos.

Cada pantalla desarrolla una idea. Al menos la mitad debe ser interactiva, sin más de dos de solo lectura seguidas. Recomienda una actividad principal por pantalla. Emplea ejemplos del puesto, define términos y escribe explicaciones que enseñen por qué. Usa solo **negrita**, *énfasis* y dos saltos de línea para párrafos; no otras marcas, etiquetas ni código. El color nunca será la única señal.

evaluacion contiene preguntas:[{enunciado,opciones,correcta}] y aprueba si se especificó. Debe tener de 4 a 10 preguntas, cada una con EXACTAMENTE 4 opciones. Varía las posiciones correctas. Nunca entregar una demo con una sola pregunta. Si son 5 preguntas y mínimo 4 aciertos, escribe aprueba:4.

certificado, si se usa, contiene únicamente firmas:["ETIQUETA 1","ETIQUETA 2"]. La plataforma aporta identidad, empresa y fecha oficial; la duración de formación procede de duracionMin. Solo se usa un logo cuando exista uno autorizado. El trabajador no edita estos datos. No inventes firmas personales, referencias verificables ni datos de participantes. El id de contenido no identifica al autor ni reemplaza automáticamente otra capacitación.

lecturas, si existen, son [{titulo,descripcion,url}] y solo pueden usar las URL verificadas proporcionadas, por HTTPS en isge360.com, trabajo.gob.ec, salud.gob.ec, iess.gob.ec, ilo.org o insst.es. No inventes enlaces, cifras ni fuentes legales. Si el material trae cifras o texto legal pendiente de revisión, indícalo brevemente en nota sin presentarlo como normativa verificada.

Comprueba antes de responder: JSON parseable; claves exactas; IDs únicos; módulos existentes; títulos dentro del límite; catálogo válido; índices correcta dentro del rango; de 4 a 10 preguntas finales con 4 opciones; aprueba válido; sin HTML/CSS/JS; recursos reales y lecturas verificadas. Entrega únicamente UN ARCHIVO JSON completo.
```

## Guardado, reanudación y registros

El avance v2 debe guardarse en el servidor, asociado a trabajador, empresa, capacitación y versión del contenido. El estado incluye pantalla actual, pantallas completas y actividades: tarjetas vistas, respuestas e intentos formativos, orden construido, barras activadas y peligros encontrados. No basta `localStorage` del HTML para reanudar desde otro dispositivo.

La plataforma debe confirmar los cambios de avance y mostrar un error recuperable si falla la conexión. Los reintentos deben ser seguros: no duplicar la finalización, el intento calificado ni el certificado por repetir una solicitud. No se debe presentar como guardado un resultado que el servidor no confirmó.

El servidor valida la interacción y la calificación; no acepta una aprobación, tiempo real, identidad o fecha elegidos por el navegador. Cada intento final, aprobado o no, debe dejar registro con usuario, empresa, curso, versión, aciertos, total, intentos, pantallas completas, inicio y fin oficiales. Una nueva versión conserva resultados y certificados históricos y separa el avance del contenido cambiado.

Los logs deben permitir diagnosticar fallos de validación, guardado y evaluación con ruta o referencia de la operación. No deben exponer claves, sesiones, cédulas completas ni respuestas correctas finales a personas no autorizadas. La lista de resultados de empresa debe reflejar solo eventos confirmados. La vista previa del personal administrativo conserva su separación respecto a los registros reales.

Estos son criterios de implementación y QA de la mejora; los artefactos por sí solos no demuestran su cumplimiento.

## QA manual antes de habilitar el curso

Ejecute el recorrido completo con una identidad de prueba autorizada y registre resultado, navegador y dispositivo. Compare el contenido con el HTML aportado, sin exigir copiar sus formularios locales de identidad o logo.

| Pantalla | Comprobación principal |
| --- | --- |
| La idea central | Ver las tres tarjetas; comprobar la idea central y el bloqueo hasta verlas todas. |
| ¿A quién protege? | Ver cuatro tarjetas; mostrar el cierre al completarlas. |
| ¿Por qué hace falta? | Mostrar cinco barras desde cero y sus detalles; permitir continuar sin tocarlas. |
| Tres caminos para lograrlo | Ver tres tarjetas y el cierre de cuatro principios. |
| Comprueba lo que entendiste | Cuatro opciones en lista; explicación, pista y revelación tras dos errores. |
| Tus derechos en el trabajo | Ver cuatro tarjetas y distinguir el aviso de detener la tarea. |
| Peligro inminente: ¿detengo o aviso? | Cuatro preguntas de dos opciones; tras un error revelar la correcta y habilitar avance al terminar todas. |
| Peligro o riesgo | Resolver las cuatro clasificaciones y conservar sus estados al volver. |
| Encuentra los peligros | Cargar bodega.svg; encontrar cinco zonas, probar cada pista y comprobar contador y lista accesible. |
| La escalera de controles | Presentar opciones mezcladas; ordenar cinco medidas, probar errores y pistas por paso. |
| Reporta: ¿qué es cada caso? | Resolver tres preguntas; mostrar flujo de cuatro pasos y cierre sobre causas. |
| El semáforo de decisión | Ver tres tarjetas; identificar rojo, amarillo y verde con texto. |
| Practica con el semáforo | Resolver cuatro preguntas de tres opciones; revelar tras dos errores sin sumar nota. |
| Tu salud también cuenta | Ver las tres situaciones y sus recomendaciones. |
| Caso: el turno de Carlos | Resolver tres decisiones en lista; desbloquearlas una a una y mostrar el cierre. |
| Cada quien tiene su parte | Resolver cuatro preguntas Estado/Empresa/Yo y revisar el texto sobre organismos paritarios. |
| La meta del país | Mostrar dos grupos de valores; activar las barras con el botón y habilitar avance. |
| Lo que me llevo | Ver las cuatro tarjetas y habilitar Ir a la evaluación. |

La referencia completa conserva exactamente los índices finales `[2, 0, 3, 1, 2]`, los enunciados y las opciones del HTML. Compruebe cinco preguntas, cuatro opciones cada una, bloqueo con respuestas faltantes, reprobación con tres aciertos, repetición y aprobación con cuatro.

Complete también estas pruebas:

- Cerrar y volver a abrir el navegador; reanudar pantalla, tarjetas, errores formativos, secuencia y peligros encontrados. Repetir desde otro dispositivo con la misma identidad.
- Simular un fallo de guardado y de envío de evaluación; comprobar mensaje, reintento sin duplicados y registro confirmado en servidor. Comprobar aislamiento entre trabajadores y empresas.
- Recorrer un curso v1 existente sin `schemaVersion`, con sus bloques HTML, paginación, evaluación, seguimiento y certificado. No convertir ni sustituir su contenido.
- Revisar las rutas existentes del catálogo, empresa, portal y visor, las autorizaciones y la vista previa sin resultados reales.
- Probar a 360 px, en celular y escritorio, con teclado y lector de pantalla. Verificar objetivos táctiles de al menos 44 × 44 px y texto base de 17 a 18 px, nunca menor de 16 px.
- Probar modo claro y oscuro, contraste AA, movimiento reducido, foco visible y retroalimentación anunciada. El color no debe ser la única señal.
- Probar importaciones inválidas: HTML, índices fuera de rango, IDs duplicados, módulos inexistentes, URL no autorizada, escena sin recurso registrado y evaluación con una pregunta. Comprobar rutas de error y advertencias visibles.
- Verificar que el certificado no esté disponible antes de aprobar; que use identidad y fecha oficiales sin edición libre; que no invente un logo y muestre los minutos de formación de duracionMin y dos etiquetas de firma. El intervalo entre inicio y fin no acredita tiempo activo.
- Imprimir o guardar el certificado en **una sola hoja A4 vertical**, sin controles, cortes ni segunda página, incluyendo nombres largos. Verificar aciertos, nota y referencia oficial.

La entrega solo debe anunciarse como funcionalmente terminada después de documentar este QA. Validar sintaxis y contrato es necesario, pero no reemplaza estas pruebas.
