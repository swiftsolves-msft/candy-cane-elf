// Storage table + a small function in front of it. No storage keys: they are switched off, and the function uses its own identity.
param location string = resourceGroup().location

@description('The only website whose pages may call the scores API from a browser')
param siteOrigin string = 'https://swiftsolves-msft.github.io'

@secure()
@minLength(20)
@description('Secret part of the private link for reading player feedback. deploy.sh makes it up and keeps it')
param feedbackKey string

var token = uniqueString(resourceGroup().id)
var blobOwner = 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'          // Storage Blob Data Owner
var tableContributor = '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'   // Storage Table Data Contributor

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'elf${token}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'
    resource code 'containers' = { name: 'code' }
  }

  resource tables 'tableServices' = {
    name: 'default'
    resource scores 'tables' = { name: 'scores' }
    resource feedback 'tables' = { name: 'feedback' }
    resource plays 'tables' = { name: 'plays' }
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'elf-plan-${token}'
  location: location
  kind: 'functionapp'
  sku: { tier: 'FlexConsumption', name: 'FC1' }
  properties: { reserved: true }
}

resource api 'Microsoft.Web/sites@2024-04-01' = {
  name: 'elf-scores-${token}'
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      cors: { allowedOrigins: [ siteOrigin ] }
      appSettings: [
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'TABLE_URL', value: storage.properties.primaryEndpoints.table }
        { name: 'FEEDBACK_KEY', value: feedbackKey }
      ]
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${storage::blobs::code.name}'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      scaleAndConcurrency: { instanceMemoryMB: 512, maximumInstanceCount: 5 }
      runtime: { name: 'node', version: '22' }
    }
  }
}

resource roles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for role in [ blobOwner, tableContributor ]: {
  name: guid(storage.id, api.id, role)
  scope: storage
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
    principalId: api.identity.principalId
    principalType: 'ServicePrincipal'
  }
}]

output apiName string = api.name
output apiUrl string = 'https://${api.properties.defaultHostName}'
