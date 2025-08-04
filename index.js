const contentful = require('contentful');
const environment = require('dotenv').config();
const fs = require('fs');
const https = require('https');
const { documentToHtmlString } = require('@contentful/rich-text-html-renderer');

const saveMediaBoolean = process.argv.includes('--save-media') || process.argv.includes('-s');

// CHECK IF DEBUG ARGUMENT IS PASSED
const debugMode = process.argv.includes('--debug') || process.argv.includes('-d');
if (debugMode) {
  console.log('Debug mode is ON');
  console.log('Environment Variables:', environment.parsed);
  console.log('Contentful Client Configuration:', {
    space: environment.parsed.space_id,
    accessToken: environment.parsed.access_token,
  });
}

// IF ENVIRONMENT VARIABLES ARE NOT SET, THROW AN ERROR
if (!environment.parsed.space_id || !environment.parsed.access_token) {
  throw new Error('Please set the environment variables SPACE_ID and ACCESS_TOKEN in a .env file.');
}

var client = contentful.createClient({
  space: environment.parsed.space_id,
  accessToken: environment.parsed.access_token,
});

const dataModels = {}
const modelObjects = {}

const saveMediaFromUrl = (url) => {
  if (!saveMediaBoolean) {
    if (debugMode) {
      console.log(`Skipping media download for URL: ${url}`);
    }
    return;
  }

  const mediaDir = './media/';
  const filename = url.split('/').pop();
  // SAVE FILE INTO SAME DIRECTORY STRUCTURE AS URL
  const dir = url.split('/').slice(2, -1).join('/');
  if (!fs.existsSync(`${mediaDir}${dir}`)) {
    fs.mkdirSync(`${mediaDir}${dir}`, { recursive: true });
  }
  const fullPath = `${mediaDir}${dir}/${filename}`

  if (fs.existsSync(fullPath)) {
    if (debugMode) {
      console.log(`File already exists: ${fullPath}`);
    }
    return;
  }

  try {
    const file = fs.createWriteStream(fullPath);
    https.get(url, (response) => {
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        if (debugMode) {
          console.log(`File downloaded: ${fullPath}`);
        }
      });
    });
  } catch (error) {
    console.error(`Error downloading file from ${url}:`, error);
  }
};

const getEntries = (offset) => {
  return client.getEntries({ skip: offset }).then(function (entries) {
    entries.items.forEach(function (entry) {
      const modelType = entry.sys.contentType.sys.id;
      if (!dataModels[modelType]) {
        dataModels[modelType] = []
      }

      let fields = entry.fields
      let m = modelObjects[modelType];

      fields.sys_id = entry.sys.id;

      // GO THROUGH EACH VALUE IN FIELDS OBJECT
      Object.keys(fields).forEach(key => {
        // IF THE VALUE IS AN OBJECT, STRINGIFY IT
        const modelField = m.find(f => f.id === key);

        if (!modelField) {
          return
        }

        if (modelField.type === 'RichText') {
          fields[key] = documentToHtmlString(fields[key]);
        } else if (modelField.type === 'Array') {
          fields[key] = fields[key].map(item => {
            if (item.fields && item.fields.file && item.fields.file.url) {
              saveMediaFromUrl(`https:${item.fields.file.url}`);
              return item.fields.file.url;
            }
            return JSON.stringify(item);
          });
        } else if (fields[key]?.fields?.file && fields[key].fields.file.url) {
          // IF THE VALUE IS A MEDIA LINK, GET THE URL
          const url = fields[key].fields.file.url;
          fields[key] = url;
          saveMediaFromUrl(`https:${url}`);
        } else if (fields[key]?.sys?.id && fields[key]?.sys?.type === 'Entry') {
          fields[key] = fields[key].sys.id;
        } else if (typeof fields[key] === 'object') {
          // IF THE VALUE IS AN OBJECT, STRINGIFY IT
          fields[key] = JSON.stringify(fields[key]);
        }
      });

      dataModels[modelType].push(fields);
    });
    // IF THERE ARE MORE ENTRIES, RECURSIVELY CALL getEntries WITH THE NEXT OFFSET
    if (debugMode) {
      console.log(`Processed ${offset} - ${offset + entries.items.length} entries...`);
    }
    if (entries.total > offset + entries.items.length) {
      return getEntries(offset + entries.items.length);
    }
    return Promise.resolve();
  })
};

const promise = client.getContentTypes().then((contentTypes) => {

  contentTypes.items.forEach(function (contentType) {
    contentType.fields.forEach(function (field) {
      if (!modelObjects[contentType.sys.id]) {
        modelObjects[contentType.sys.id] = [];
      }
      modelObjects[contentType.sys.id].push({
        id: field.id,
        type: field.type,
        array: field.type === 'Array',
        media: field.items && field.items.linkType === 'Asset' && field.items.type === 'Link' ? true : false,
      });
    });
  })
});

promise.then(() => {
  const entriesPromise = getEntries(0);

  const exportDir = './exports/';
  if (!fs.existsSync(exportDir)) {
    fs.mkdirSync(exportDir);
  }

  entriesPromise.then(() => {
    Object.keys(dataModels).forEach(modelType => {
      const fs = require('fs');
      const csvWriter = require('csv-writer').createObjectCsvWriter({
        path: `${exportDir}${modelType}.csv`,
        header: Object.keys(dataModels[modelType][0]).map(key => ({ id: key, title: key })),
      });

      csvWriter.writeRecords(dataModels[modelType])
        .then(() => {
          console.log(`${modelType}.csv created successfully.`);
        });
    });
  })
})
