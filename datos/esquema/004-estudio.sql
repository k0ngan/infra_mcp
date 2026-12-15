CREATE SCHEMA estudio;

CREATE TABLE estudio.pasajes (
    ambito text NOT NULL,
    curso bigint NOT NULL,
    corrida text NOT NULL,
    posicion integer NOT NULL,
    texto text NOT NULL,
    cita text NOT NULL,
    archivo text NOT NULL,
    lugar text NOT NULL,
    sha256 text NOT NULL,
    vector tsvector NOT NULL,
    PRIMARY KEY (ambito, curso, corrida, posicion)
);

CREATE INDEX pasajes_vector ON estudio.pasajes USING gin (vector);
