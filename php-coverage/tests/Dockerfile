# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

ARG PHP_IMAGE=php:8.4-cli-bookworm@sha256:54b467ede1db96c66675e7b78457dd43729d0e7be31978d4a1e5c069ceabcf76
FROM composer:2.11.4@sha256:d301f89c4b4af25be5c735b80cac42e3caaa06c638006b10fa81ab39c4d92646 AS report
WORKDIR /opt/report
COPY v1/composer.json v1/composer.lock ./
# The extension is built against the target PHP below.
RUN composer validate --strict --no-check-publish --no-check-all \
    && composer install --ignore-platform-req=ext-pcov --no-dev --no-plugins --no-scripts --no-progress --prefer-dist

FROM ${PHP_IMAGE}
COPY v1/composer.json v1/build-pcov.sh /php-coverage/v1/
RUN sh /php-coverage/v1/build-pcov.sh /opt/pcov \
    && ln -s /opt/pcov/tools /opt/pcov-tools \
    && echo 'extension=/opt/pcov/pcov.so' > "$PHP_INI_DIR/conf.d/pcov.ini"
COPY --from=report /opt/report /opt/report
COPY v1/*.php /php-coverage/v1/
RUN php /php-coverage/v1/verify.php /opt/report/vendor/autoload.php
CMD ["php", "-d", "pcov.directory=/tmp", "-d", "pcov.exclude=", "/php-coverage/tests/coverage.php"]
