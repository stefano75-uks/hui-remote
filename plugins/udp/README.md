Plugin Capacitor minimale: socket UDP (bind su porta, send, ricezione eventi) per Android e iOS.
Usato da HUI Remote per RTP-MIDI. API: open({port}) -> {id,port}, send({id,host,port,data(base64)}), close({id}), evento "message" {id,data,host,port}.
