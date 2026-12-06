FROM maven:3.9-eclipse-temurin-17@sha256:1a352420f7aba21f5ad08df31bab55f74c013fb491f1ae8ab1dd7ff9ed698584 AS build
WORKDIR /reader
COPY pom.xml .
RUN mvn --batch-mode -q dependency:go-offline
COPY src src
RUN mvn --batch-mode -q verify

FROM eclipse-temurin:17-jre@sha256:d5ba8a33c5ed157816c148ec3010926438430d197cd435324c9ef17fd86df75f
WORKDIR /reader
COPY --from=build /reader/target/document-reader-1.0.0.jar reader.jar
USER 65534:65534
ENTRYPOINT ["java", "-Xmx128m", "-Djava.io.tmpdir=/tmp", "-Djava.awt.headless=true", "-jar", "/reader/reader.jar"]
