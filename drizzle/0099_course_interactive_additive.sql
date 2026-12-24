CREATE TABLE IF NOT EXISTS `courseInteractiveProgress` (
  `workerId` INT NOT NULL,
  `lessonId` INT NOT NULL,
  `contentVersion` VARCHAR(64) NOT NULL,
  `companyId` INT NOT NULL,
  `progressJson` LONGTEXT NOT NULL,
  `startedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`workerId`, `lessonId`, `contentVersion`),
  KEY `course_interactive_progress_company` (`companyId`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `courseEvaluationAttempts` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `workerId` INT NOT NULL,
  `companyId` INT NOT NULL,
  `lessonId` INT NOT NULL,
  `contentVersion` VARCHAR(64) NOT NULL,
  `requestId` VARCHAR(36) NULL,
  `attemptNumber` INT NOT NULL,
  `startedAt` TIMESTAMP(3) NOT NULL,
  `finishedAt` TIMESTAMP(3) NOT NULL,
  `completedScreens` INT NOT NULL,
  `answersJson` LONGTEXT NOT NULL,
  `correctCount` INT NOT NULL,
  `questionCount` INT NOT NULL,
  `scoreTenths` INT NOT NULL,
  `passed` TINYINT(1) NOT NULL,
  `responseJson` LONGTEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `course_evaluation_attempt_retry` (`workerId`, `lessonId`, `requestId`),
  UNIQUE KEY `course_evaluation_attempt_ordinal` (`workerId`, `lessonId`, `attemptNumber`),
  KEY `course_evaluation_attempt_company` (`companyId`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `courseInteractiveAssets` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `moduleId` INT NOT NULL,
  `ownerScope` VARCHAR(48) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `storageKey` VARCHAR(500) NOT NULL,
  `contentType` VARCHAR(32) NOT NULL,
  `sizeBytes` INT NOT NULL,
  `createdByAccountId` INT NOT NULL,
  `createdAt` TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `course_interactive_asset_name` (`moduleId`, `ownerScope`, `name`)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS `courseInteractiveCertificateSnapshots` (
  `workerId` INT NOT NULL,
  `kind` enum('capacitacion','modulo','campo') NOT NULL,
  `targetId` INT NOT NULL,
  `companyId` INT NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `snapshotJson` LONGTEXT NOT NULL,
  `issuedAt` TIMESTAMP(3) NOT NULL,
  PRIMARY KEY (`workerId`, `kind`, `targetId`),
  UNIQUE KEY `course_interactive_certificate_code` (`code`)
) ENGINE=InnoDB;
