'use strict';
// Respuesta de un grupo de rutas cuando el pedido no era suyo: el servidor sigue con el siguiente grupo.
module.exports = { SIGUE: Symbol('sigue') };
